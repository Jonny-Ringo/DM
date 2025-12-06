// STORY-027: Emoji & Reactions Module
// Handles emoji picker UI and reaction management for messages

import { userAddress as coreUserAddress } from '../core/wallet-login.js';
import { showToast } from './core-ui.js';
import { EmojiUtils } from './emoji-palette.js';

// ===== REACTION STATE =====

// Global reaction state tracking
const chatReactionStateHashes = new Map(); // chatId -> lastKnownReactionStateHash
const reactionIndex = new Map(); // chatId -> Map(messageId -> Map(emoji -> Set(addresses)))

// Current reaction context (for emoji picker modal)
let currentReactionMessageId = null;
let currentReactionMode = 'add'; // 'add' or 'replace'
let currentReactionEmoji = null; // Emoji being replaced

// ===== REACTION RENDERING =====

/**
 * Render reaction chips for a message
 * @param {Array} reactions - Array of reaction objects
 * @param {string} messageId - Message ID
 * @param {boolean} isSentByUser - Whether message was sent by current user
 * @returns {DocumentFragment} Fragment containing reaction chips
 */
function renderMessageReactions(reactions, messageId, isSentByUser = false) {
    if (!reactions || reactions.length === 0) {
        return '';
    }
    const reactionMap = {};
    reactions.forEach(reaction => {
        const reactorAddress = reaction.user || reaction.reactorAddress;

        if (!reactorAddress) {
            console.warn('⚠️ Skipping reaction with no user address:', reaction);
            return;
        }

        if (!reactionMap[reaction.emoji]) {
            reactionMap[reaction.emoji] = {
                count: 0,
                users: [],
                hasMyReaction: false
            };
        }
        reactionMap[reaction.emoji].count++;
        reactionMap[reaction.emoji].users.push(reactorAddress);
        if (reactorAddress === coreUserAddress) {
            reactionMap[reaction.emoji].hasMyReaction = true;
        }
    });

    const fragment = document.createDocumentFragment();
    const template = document.getElementById('reactionChipTemplate');

    Object.entries(reactionMap).forEach(([emoji, data]) => {
        const chipElement = template.content.cloneNode(true);
        const chip = chipElement.querySelector('.reaction-chip');

        if (data.hasMyReaction) {
            chip.classList.add('my-reaction');
        }
        chip.classList.add('clickable');
        chip.title = data.users.map(u => u.slice(0, 8) + '...').join(', ');
        chip.setAttribute('data-message-id', messageId);
        chip.setAttribute('data-emoji', emoji);
        chip.setAttribute('data-has-my-reaction', data.hasMyReaction);

        chipElement.querySelector('.reaction-emoji').textContent = emoji;
        chipElement.querySelector('.reaction-count').textContent = data.count;

        fragment.appendChild(chipElement);
    });

    return fragment;
}

// ===== EMOJI PICKER UI =====

/**
 * Open emoji picker modal for a message
 * @param {string} messageId - Message ID to react to
 * @param {string} mode - 'add' or 'replace'
 * @param {string} currentEmoji - Emoji being replaced (if mode is 'replace')
 */
function openEmojiPicker(messageId, mode = 'add', currentEmoji = null) {
    currentReactionMessageId = messageId;
    currentReactionMode = mode;
    currentReactionEmoji = currentEmoji;

    const modal = document.getElementById('emojiPickerModal');
    const emojiGrid = document.getElementById('emojiGrid');

    const modalHeader = modal.querySelector('.modal-header h3');
    if (modalHeader) {
        if (mode === 'replace' && currentEmoji) {
            modalHeader.textContent = `Replace ${currentEmoji} with:`;
        } else {
            modalHeader.textContent = 'React with:';
        }
    }

    emojiGrid.innerHTML = '';

    populateEmojiGrid('quick');

    setupEmojiTabs();

    modal.classList.add('open');
}

/**
 * Setup emoji category tabs
 */
function setupEmojiTabs() {
    const tabs = document.querySelectorAll('.emoji-tab');
    tabs.forEach(tab => {
        tab.addEventListener('click', () => {
            tabs.forEach(t => t.classList.remove('active'));

            tab.classList.add('active');

            const category = tab.dataset.category;
            populateEmojiGrid(category);
        });
    });
}

/**
 * Populate emoji grid with emojis from a category
 * @param {string} category - Emoji category
 */
function populateEmojiGrid(category) {
    const emojiGrid = document.getElementById('emojiGrid');
    const emojis = (typeof EmojiUtils !== 'undefined' ? EmojiUtils : window.EmojiUtils).getByCategory(category);

    emojiGrid.innerHTML = '';
    const template = document.getElementById('emojiButtonTemplate');

    emojis.forEach(emoji => {
        const buttonElement = template.content.cloneNode(true);
        const button = buttonElement.querySelector('.emoji-item');

        button.textContent = emoji.emoji;
        button.title = emoji.name;
        button.setAttribute('data-emoji', emoji.emoji);

        emojiGrid.appendChild(buttonElement);
    });
}

/**
 * Select emoji from picker
 * @param {string} emoji - Selected emoji
 */
function selectEmoji(emoji, currentChat, sendToChatHost) {
    document.getElementById('emojiPickerModal').classList.remove('open');

    if (currentReactionMode === 'replace' && currentReactionEmoji) {
        replaceReaction(currentReactionMessageId, currentReactionEmoji, emoji, currentChat, sendToChatHost);
    } else {
        sendReaction(currentReactionMessageId, emoji, currentChat, sendToChatHost);
    }
}

// ===== REACTION SENDING =====

/**
 * Send reaction to a message
 * @param {string} messageId - Message ID
 * @param {string} emoji - Emoji to react with
 */
async function sendReaction(messageId, emoji, currentChat, sendToChatHost) {
    try {
        if (!currentChat) {
            showToast('No active chat', 'error');
            return;
        }

        // Client-side preflight de-duplication check
        const chatReactionIndex = reactionIndex.get(currentChat);
        if (chatReactionIndex?.get(messageId)?.get(emoji)?.has(coreUserAddress)) {
            console.log('⏭️ User already reacted with this emoji, skipping');
            showToast('You already reacted with this emoji', 'info');
            return;
        }
        console.log('⚡ Optimistically adding reaction:', { messageId, emoji });
        addReactionToMessage(messageId, emoji);
        cacheReactionLocally(currentChat, messageId, emoji);

        const tags = [
            { name: 'Action', value: 'add-reaction' },
            { name: 'Chat-Id', value: currentChat },
            { name: 'Message-Id', value: messageId },
            { name: 'Emoji', value: emoji }
        ];

        sendToChatHost(currentChat, tags, '').then(response => {
            console.log('🔄 Reaction sent to server:', { messageId, emoji });
        }).catch(error => {
            console.warn('⚠️ Reaction send failed, will retry on next refresh:', error);
        });

        console.log('✅ Reaction displayed instantly, server sync in background');

    } catch (error) {
        console.error('Failed to send reaction:', error);
        showToast('Failed to send reaction', 'error');
    }
}

/**
 * Replace an existing reaction with a new one
 * @param {string} messageId - Message ID
 * @param {string} oldEmoji - Old emoji
 * @param {string} newEmoji - New emoji
 */
async function replaceReaction(messageId, oldEmoji, newEmoji, currentChat, sendToChatHost) {
    try {
        if (!currentChat) {
            showToast('No active chat', 'error');
            return;
        }

        console.log(`🔄 Replacing reaction: ${oldEmoji} → ${newEmoji}`);

        removeReactionFromMessage(messageId, oldEmoji);

        removeReactionFromCache(currentChat, messageId, oldEmoji);

        addReactionToMessage(messageId, newEmoji);

        cacheReactionLocally(currentChat, messageId, newEmoji);

        const tags = [
            { name: 'Action', value: 'replace-reaction' },
            { name: 'Chat-Id', value: currentChat },
            { name: 'Message-Id', value: messageId },
            { name: 'Old-Emoji', value: oldEmoji },
            { name: 'New-Emoji', value: newEmoji }
        ];

        sendToChatHost(currentChat, tags, '').then(response => {
            console.log('🔄 Reaction replaced on server:', { messageId, oldEmoji, newEmoji });
        }).catch(error => {
            console.warn('⚠️ Reaction replace failed, will retry on next refresh:', error);
        });

        console.log('✅ Reaction replaced instantly, server sync in background');

    } catch (error) {
        console.error('Failed to replace reaction:', error);
        showToast('Failed to replace reaction', 'error');
    }
}

/**
 * Toggle reaction on a message (quick reaction)
 * @param {string} emoji - Emoji to toggle
 * @param {string} messageId - Message ID
 */
async function toggleReaction(emoji, messageId, currentChat, sendToChatHost) {
    await sendReaction(messageId, emoji, currentChat, sendToChatHost);
}

// ===== REACTION UI MANIPULATION =====

/**
 * Add reaction chip to message DOM
 * @param {string} messageId - Message ID
 * @param {string} emoji - Emoji
 */
function addReactionToMessage(messageId, emoji) {
    const messageElement = document.querySelector(`[data-message-id="${messageId}"]`);
    if (!messageElement) {
        console.error('❌ Message element not found:', messageId);
        return;
    }

    const reactionsContainer = messageElement.querySelector(`#reactions-${messageId}`);
    if (!reactionsContainer) {
        console.error('❌ Reactions container not found for message:', messageId);
        return;
    }

    const existingEmojiChip = Array.from(reactionsContainer.querySelectorAll('.reaction-chip'))
        .find(chip => chip.querySelector('.reaction-emoji')?.textContent === emoji);

    if (existingEmojiChip) {
        const countSpan = existingEmojiChip.querySelector('.reaction-count');
        const currentCount = parseInt(countSpan.textContent) || 0;
        countSpan.textContent = currentCount + 1;

        existingEmojiChip.classList.add('my-reaction');

        existingEmojiChip.classList.add('reaction-added');
        setTimeout(() => existingEmojiChip.classList.remove('reaction-added'), 300);
    } else {
        const template = document.getElementById('reactionChipTemplate');
        const chipElement = template.content.cloneNode(true);
        const chip = chipElement.querySelector('.reaction-chip');

        chip.classList.add('my-reaction', 'reaction-added', 'clickable');
        chip.title = coreUserAddress.slice(0, 8) + '...';
        chip.setAttribute('data-message-id', messageId);
        chip.setAttribute('data-emoji', emoji);
        chip.setAttribute('data-has-my-reaction', 'true');

        chipElement.querySelector('.reaction-emoji').textContent = emoji;
        chipElement.querySelector('.reaction-count').textContent = '1';

        reactionsContainer.appendChild(chipElement);

        setTimeout(() => {
            const newReaction = reactionsContainer.querySelector('.reaction-added');
            if (newReaction) {
                newReaction.classList.remove('reaction-added');
            }
        }, 300);
    }
}

/**
 * Remove reaction chip from message DOM
 * @param {string} messageId - Message ID
 * @param {string} emoji - Emoji
 */
function removeReactionFromMessage(messageId, emoji) {
    try {
        const messageElement = document.querySelector(`[data-message-id="${messageId}"]`);
        if (!messageElement) {
            console.error('❌ Message element not found:', messageId);
            return;
        }

        const reactionsContainer = messageElement.querySelector(`#reactions-${messageId}`);
        if (!reactionsContainer) {
            console.error('❌ Reactions container not found for message:', messageId);
            return;
        }

        const reactionChips = Array.from(reactionsContainer.querySelectorAll('.reaction-chip'));
        const chipToRemove = reactionChips.find(chip => {
            const emojiSpan = chip.querySelector('.reaction-emoji');
            return emojiSpan && emojiSpan.textContent === emoji && chip.classList.contains('my-reaction');
        });

        if (chipToRemove) {
            const countSpan = chipToRemove.querySelector('.reaction-count');
            const currentCount = parseInt(countSpan.textContent) || 1;

            if (currentCount > 1) {
                countSpan.textContent = currentCount - 1;
                chipToRemove.classList.remove('my-reaction');
            } else {
                chipToRemove.remove();
            }
        }
    } catch (error) {
        console.error('Failed to remove reaction from message:', error);
    }
}

/**
 * Show info about who reacted with an emoji
 * @param {string} messageId - Message ID
 * @param {string} emoji - Emoji
 */
function showReactionInfo(messageId, emoji, currentChat) {
    try {
        const chatReactionIndex = reactionIndex.get(currentChat);
        if (!chatReactionIndex) {
            console.warn('⚠️ No reaction index for current chat');
            return;
        }

        const messageReactionMap = chatReactionIndex.get(messageId);
        if (!messageReactionMap) {
            console.warn('⚠️ No reactions found for message:', messageId);
            return;
        }

        const addressSet = messageReactionMap.get(emoji);
        if (!addressSet || addressSet.size === 0) {
            console.warn('⚠️ No addresses found for emoji:', emoji);
            return;
        }

        const addresses = Array.from(addressSet);

        const container = document.createElement('div');
        container.style.textAlign = 'left';

        const header = document.createElement('strong');
        header.style.fontSize = '1.2em';
        header.textContent = `${emoji} reacted by:`;

        const list = document.createElement('ul');
        list.style.marginTop = '8px';
        list.style.paddingLeft = '20px';
        list.style.listStyleType = 'none';

        addresses.forEach(addr => {
            const listItem = document.createElement('li');
            listItem.style.margin = '4px 0';
            listItem.textContent = addr === coreUserAddress
                ? 'You'
                : `${addr.slice(0, 8)}...${addr.slice(-8)}`;
            list.appendChild(listItem);
        });

        container.appendChild(header);
        container.appendChild(list);

        showToast(container, 'info', 5000);

    } catch (error) {
        console.error('❌ Failed to show reaction info:', error);
    }
}

// ===== REACTION CACHE MANAGEMENT =====

/**
 * Cache reaction locally (optimistic update)
 * @param {string} chatId - Chat ID
 * @param {string} messageId - Message ID
 * @param {string} emoji - Emoji
 */
function cacheReactionLocally(chatId, messageId, emoji) {
    try {
        const reactionsKey = `reactions_${chatId}`;
        const stateHashKey = `reactionsStateHash_${chatId}`;

        let cachedReactions = [];
        const storedReactions = localStorage.getItem(reactionsKey);
        if (storedReactions) {
            cachedReactions = JSON.parse(storedReactions);
        }

        if (!coreUserAddress) {
            console.error('❌ CRITICAL: coreUserAddress is undefined when caching reaction!', { chatId, messageId, emoji });
            throw new Error('coreUserAddress is required for reaction caching');
        }

        const newReaction = {
            id: `local_${Date.now()}_${Math.random().toString(36).substring(2, 15)}`,
            messageId: messageId,
            emoji: emoji,
            reactorAddress: coreUserAddress,
            timestamp: Date.now() / 1000
        };


        cachedReactions = cachedReactions.filter(r =>
            !(r.messageId === messageId && (r.user === coreUserAddress || r.reactorAddress === coreUserAddress))
        );

        cachedReactions.push(newReaction);

        localStorage.setItem(reactionsKey, JSON.stringify(cachedReactions));

        const localStateHash = `local_${Date.now()}_${cachedReactions.length}`;
        localStorage.setItem(stateHashKey, localStateHash);

        console.log('💾 Cached reaction locally:', { chatId, messageId, emoji, totalReactions: cachedReactions.length });

    } catch (error) {
        console.error('Failed to cache reaction locally:', error);
    }
}

/**
 * Remove reaction from local cache
 * @param {string} chatId - Chat ID
 * @param {string} messageId - Message ID
 * @param {string} emoji - Emoji
 */
function removeReactionFromCache(chatId, messageId, emoji) {
    try {
        const reactionsKey = `reactions_${chatId}`;

        let cachedReactions = [];
        const storedReactions = localStorage.getItem(reactionsKey);
        if (storedReactions) {
            cachedReactions = JSON.parse(storedReactions);
        }

        cachedReactions = cachedReactions.filter(r =>
            !(r.messageId === messageId && r.emoji === emoji &&
              (r.user === coreUserAddress || r.reactorAddress === coreUserAddress))
        );

        localStorage.setItem(reactionsKey, JSON.stringify(cachedReactions));

        console.log(`🗑️ Removed ${emoji} reaction from local cache for message ${messageId}`);
    } catch (error) {
        console.error('Failed to remove reaction from cache:', error);
    }
}

// ===== REACTION HYDRATION =====

/**
 * Hydrate reactions from server data into local cache and DOM
 * @param {string} chatId - Chat ID
 * @param {object} chat - Chat object with reactions
 */
function hydrateReactions(chatId, chat) {
    try {
        const startTime = performance.now();
        console.log(`🎭 Hydrating reactions for chat ${chatId}`);

        const serverReactions = chat.reactions || [];
        const serverStateHash = chat.reactionsStateHash || '';

        const reactionsKey = `reactions_${chatId}`;
        const stateHashKey = `reactionsStateHash_${chatId}`;
        const cachedReactionsStr = localStorage.getItem(reactionsKey);
        const cachedStateHash = localStorage.getItem(stateHashKey);

        let finalReactions = [];

        if (cachedStateHash && cachedStateHash.startsWith('local_')) {
            console.log('🔄 Merging server reactions with local optimistic cache');
            finalReactions = [...serverReactions];

            if (cachedReactionsStr) {
                const cachedReactions = JSON.parse(cachedReactionsStr);
                cachedReactions.forEach(localReaction => {
                    const localUser = localReaction.user || localReaction.reactorAddress;
                    const existsOnServer = serverReactions.some(serverReaction => {
                        const serverUser = serverReaction.user || serverReaction.reactorAddress;
                        return serverReaction.messageId === localReaction.messageId &&
                               serverUser === localUser &&
                               serverReaction.emoji === localReaction.emoji;
                    });

                    if (!existsOnServer) {
                        console.log('📤 Local optimistic reaction not yet on server:', localReaction);
                        finalReactions.push(localReaction);
                    }
                });
            }

            localStorage.setItem(stateHashKey, serverStateHash);
            localStorage.setItem(reactionsKey, JSON.stringify(finalReactions));

        } else if (cachedStateHash === serverStateHash && cachedReactionsStr) {
            console.log('✅ Reaction cache is current, using cached data');
            finalReactions = JSON.parse(cachedReactionsStr);

        } else {
            console.log('🔄 Updating reaction cache from server');
            finalReactions = serverReactions;
            localStorage.setItem(reactionsKey, JSON.stringify(finalReactions));
            localStorage.setItem(stateHashKey, serverStateHash);
        }

        const chatReactionIndex = new Map(); // messageId -> Map(emoji -> Set(addresses))

        finalReactions.forEach(reaction => {
            const { messageId, emoji, user, reactorAddress } = reaction;
            const address = user || reactorAddress;

            if (!messageId || !emoji || !address) {
                console.warn('⚠️ Invalid reaction data:', reaction);
                return;
            }

            if (!chatReactionIndex.has(messageId)) {
                chatReactionIndex.set(messageId, new Map());
            }
            const messageReactionMap = chatReactionIndex.get(messageId);

            if (!messageReactionMap.has(emoji)) {
                messageReactionMap.set(emoji, new Set());
            }
            const addressSet = messageReactionMap.get(emoji);

            addressSet.add(address);
        });

        reactionIndex.set(chatId, chatReactionIndex);

        chatReactionIndex.forEach((messageReactionMap, messageId) => {
            const reactionsContainer = document.getElementById(`reactions-${messageId}`);
            if (reactionsContainer) {
                const reactionsArray = [];
                messageReactionMap.forEach((addressSet, emoji) => {
                    addressSet.forEach(address => {
                        reactionsArray.push({ emoji, user: address, reactorAddress: address, messageId });
                    });
                });

                const messageElement = reactionsContainer.closest('[data-message-id]');
                const isSentByUser = messageElement?.classList.contains('sent') || false;
                reactionsContainer.innerHTML = '';
                reactionsContainer.appendChild(renderMessageReactions(reactionsArray, messageId, isSentByUser));
            }
        });

        const duration = performance.now() - startTime;
        console.log(`📊 Reaction hydration complete: ${finalReactions.length} reactions, ${chatReactionIndex.size} messages in ${duration.toFixed(2)}ms`);

    } catch (error) {
        console.error('❌ Failed to hydrate reactions:', error);
    }
}

/**
 * Merge reactions array with messages array
 * @param {Array} messages - Messages array
 * @param {Array} reactions - Reactions array
 */
function mergeReactionsWithMessages(messages, reactions) {
    messages.forEach(message => {
        const messageReactions = reactions.filter(r => r.messageId === message.id);
        message.reactions = messageReactions;
    });
}

// ===== EXPORTS =====

export {
    // State
    chatReactionStateHashes,
    reactionIndex,
    currentReactionMessageId,
    currentReactionMode,
    currentReactionEmoji,

    // Rendering
    renderMessageReactions,

    // Emoji Picker UI
    openEmojiPicker,
    setupEmojiTabs,
    populateEmojiGrid,
    selectEmoji,

    // Reaction Actions
    sendReaction,
    replaceReaction,
    toggleReaction,

    // UI Manipulation
    addReactionToMessage,
    removeReactionFromMessage,
    showReactionInfo,

    // Cache Management
    cacheReactionLocally,
    removeReactionFromCache,

    // Hydration
    hydrateReactions,
    mergeReactionsWithMessages
};

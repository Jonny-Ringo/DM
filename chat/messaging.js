// STORY-027: Messaging Module (chat/messaging.js)
// Main messaging functionality - all chat operations, message rendering, and chat management

// External dependencies
import { connect, createSigner } from '@permaweb/aoconnect/browser';
import { WanderConnect } from "@wanderapp/connect";
import { EmojiPalette, EmojiUtils } from "../ui/emoji-palette.js";

// Crypto module
import {
    b64urlToUint8,
    uint8ToB64url,
    ensureIv12,
    encryptChatPayload,
    decryptChatPayload,
    importAesKey,
    exportAesKeyToB64url,
    ArweaveHybridCrypto,
    savePublicKeyToCache,
    loadPublicKeyFromCache,
    loadAllCachedPublicKeys
} from "../core/cryptoCodec.js";

// Core modules
import {
    currentSession as sessionState,
    activePollers as activeSessionPollers,
    activeTimers as activeSessionTimers,
    storage as sessionStorage,
    generateSessionId,
    startSession as startNewSession,
    cancelAllPollers,
    cancelAllTimers,
    setTrackedTimeout,
    setTrackedInterval,
    assertCurrentWalletOwnsSession
} from '../core/session.js';

import {
    wallet as coreWallet,
    userAddress as coreUserAddress,
    walletType as coreWalletType,
    wanderConnect as coreWanderConnect,
    ao as coreAo,
    userProcessId as coreUserProcessId,
    allUserProcesses as coreAllUserProcesses,
    MASTER_PROCESS_ID,
    BUILD_VERSION,
    hybridCrypto as coreHybridCrypto,
    connectWallet,
    disconnectWallet,
    loginToMasterProcess,
    showWalletSelectionModal,
    closeWalletSelectionModal,
    setupCurrentWallet,
    setStatus
} from '../core/wallet-login.js';

// UI modules
import {
    themeManager,
    toastManager,
    showToast,
    showMainInterface,
    hideMainInterface,
    showWalletApprovalOverlay,
    hideWalletApprovalOverlay
} from '../ui/core-ui.js';

import {
    chatReactionStateHashes,
    reactionIndex,
    renderMessageReactions,
    openEmojiPicker,
    selectEmoji,
    sendReaction,
    replaceReaction,
    toggleReaction,
    showReactionInfo,
    hydrateReactions,
    mergeReactionsWithMessages
} from '../ui/emoji-reactions.js';

// Contacts module
import {
    userContacts as contactsCache,
    contactsStateHash as contactsHash,
    generateContactsStateHash,
    loadLocalContacts,
    saveLocalContacts,
    encryptContactsBlob,
    decryptContactsBlob,
    sendContactsUpdate,
    addContact,
    handleContactsData,
    renderContactsList,
    renderContactPickerList,
    selectContactForChat,
    openContactsModal,
    closeContactsModal,
    openAddContactModal,
    closeAddContactModal,
    openContactPickerModal,
    closeContactPickerModal
} from '../contacts/contacts.js';

// ===== RE-EXPORT IMPORTED VARIABLES FOR BACKWARD COMPATIBILITY =====
// Note: We use core* names directly now to avoid stale references

// Keep these re-exports for variables that don't get reassigned:
let walletType = coreWalletType;
let wanderConnect = coreWanderConnect;
let allUserProcesses = coreAllUserProcesses;

let userContacts = contactsCache;
let contactsStateHash = contactsHash;

const currentSession = sessionState;
const activePollers = activeSessionPollers;
const activeTimers = activeSessionTimers;
const storage = sessionStorage;

// Make MASTER_PROCESS_ID available globally for onclick handlers
window.MASTER_PROCESS_ID = MASTER_PROCESS_ID;

// ===== MESSAGING-SPECIFIC STATE =====

let currentChat = null;

let displayMessagesCache = {}; // For rendering merged messages from both users
let ownMessagesCache = {}; // Only current user's messages for encryption/sending

let allChatsCache = {};
let allChatsCacheTimestamp = 0;

let chatRoute = {}; // Persisted per coreWallet as hypergram:${addr}:chatRoute
let currentChatHost = null; // Current chat's host process

const chatSendingLocks = new Map(); // chatId -> {timestamp: number, timeoutId: number}
const chatRefreshLocks = new Map(); // chatId -> {isRefreshing: boolean, timestamp: number, timeoutId: number}
const refreshController = new Map();
const chatServerTotals = new Map(); // chatId -> server-reported total_messageCount

let chatUnreadCounts = {};

const chatLoadingState = {
    processStates: new Map(), // processId -> {status: 'loading'|'success'|'error', chats: [], retryCount: 0, lastAttempt: null}
    totalProcesses: 0,
    loadedProcesses: 0,
    isInitialized: false
};

function getProcessState(processId) {
    return chatLoadingState.processStates.get(processId) || {
        status: 'loading',
        chats: [],
        retryCount: 0,
        lastAttempt: null
    };
}

function updateProcessState(processId, updates) {
    const currentState = getProcessState(processId);
    const newState = {
        ...currentState,
        ...updates,
        lastAttempt: Date.now()
    };
    chatLoadingState.processStates.set(processId, newState);
    return newState;
}

function getLoadingStats() {
    const states = Array.from(chatLoadingState.processStates.values());
    return {
        total: chatLoadingState.totalProcesses,
        loading: states.filter(s => s.status === 'loading').length,
        success: states.filter(s => s.status === 'success').length,
        error: states.filter(s => s.status === 'error').length,
        totalChats: states.reduce((sum, s) => sum + s.chats.length, 0)
    };
}

function resetChatLoadingState() {
    chatLoadingState.processStates.clear();
    chatLoadingState.totalProcesses = 0;
    chatLoadingState.loadedProcesses = 0;
    chatLoadingState.isInitialized = false;
}

// ===== MESSAGING FUNCTIONS =====

async function loadUserChats() {
            try {
                // Only start a new session if wallet address changed (to avoid killing timers on refresh)
                if (sessionState.address !== coreUserAddress) {
                    console.log('💡 Wallet changed, starting new session');
                    startNewSession(coreUserAddress, {
                        allChatsCache: { value: allChatsCache },
                        displayMessagesCache: { value: displayMessagesCache },
                        ownMessagesCache: { value: ownMessagesCache },
                        chatRoute: { value: chatRoute },
                        currentChatHost: { value: currentChatHost },
                        chatReactionStateHashes: chatReactionStateHashes,
                        reactionIndex: reactionIndex,
                        refreshController: refreshController,
                        chatServerTotals: chatServerTotals,
                        chatSendingLocks: chatSendingLocks,
                        chatRefreshLocks: chatRefreshLocks
                    });
                } else {
                    console.log('💡 Same wallet, keeping existing session');
                }

                if (!allUserProcesses || (allUserProcesses.owned.length === 0 && allUserProcesses.recipient.length === 0)) {
                    console.error('❌ No processes available');
                    const template = document.getElementById('noProcessesTemplate');
                    const chatsList = document.getElementById('chatsList');
                    chatsList.innerHTML = '';
                    chatsList.appendChild(template.content.cloneNode(true));
                    return;
                }

                initializeChatPlaceholders();

                await loadChatsAsync();

            } catch (error) {
                console.error('Failed to load user chats:', error);
                const template = document.getElementById('failedChatsTemplate');
                const chatsList = document.getElementById('chatsList');
                chatsList.innerHTML = '';
                chatsList.appendChild(template.content.cloneNode(true));
            }
        }

        function initializeChatPlaceholders() {
            if (chatLoadingState.isInitialized) {
                console.log('🔄 Chat loading already initialized, resetting...');
                resetChatLoadingState();
            }
            
            const allProcessIds = [...allUserProcesses.owned, ...allUserProcesses.recipient];
            chatLoadingState.totalProcesses = allProcessIds.length;
            chatLoadingState.loadedProcesses = 0;
            chatLoadingState.isInitialized = true;
            
            console.log('🔄 Initializing placeholders for', allProcessIds.length, 'processes');
            
            const placeholders = allProcessIds.map(processId => {
                updateProcessState(processId, {
                    status: 'loading',
                    chats: [],
                    retryCount: 0
                });
                
                return createChatPlaceholder(processId);
            }).join('');
            
            const chatsList = document.getElementById('chatsList');

            const template = document.getElementById('chatLoadingHeaderTemplate');
            const header = template.content.cloneNode(true);
            header.querySelector('.chat-loading-progress').textContent =
                `Loading chat... (0/${allProcessIds.length})`;

            chatsList.innerHTML = '';
            chatsList.appendChild(header);
            chatsList.innerHTML += placeholders;
            
            console.log('📊 Initial loading state:', getLoadingStats());
        }

        function createChatPlaceholder(processId, status = 'loading', errorMessage = null) {
            const state = getProcessState(processId);
            const shortId = processId.slice(0, 8) + '...';

            switch (status) {
                case 'loading': {
                    const template = document.getElementById('chatPlaceholderLoadingTemplate');
                    const element = template.content.cloneNode(true);
                    const chatItem = element.querySelector('.chat-item');

                    chatItem.setAttribute('data-process-id', processId);
                    element.querySelector('.chat-item-process-id').textContent = `Process: ${shortId}`;

                    return chatItem.outerHTML;
                }

                case 'error': {
                    const template = document.getElementById('chatPlaceholderErrorTemplate');
                    const element = template.content.cloneNode(true);
                    const chatItem = element.querySelector('.chat-item');

                    chatItem.setAttribute('data-process-id', processId);
                    element.querySelector('.chat-item-process-id').textContent = `Process: ${shortId}`;
                    element.querySelector('.chat-item-status').textContent = errorMessage || 'Connection failed';

                    const retryBtn = element.querySelector('.chat-item-retry-btn');
                    retryBtn.textContent = `Retry${state?.retryCount > 0 ? ` (attempt ${state.retryCount + 1})` : ''}`;
                    retryBtn.setAttribute('data-process-id', processId);

                    return chatItem.outerHTML;
                }

                default:
                    return '';
            }
        }

        async function loadChatsAsync() {
            const allProcessIds = [...allUserProcesses.owned, ...allUserProcesses.recipient];
            
            console.log('🚀 Starting truly async chat loading for', allProcessIds.length, 'processes');
            
            allProcessIds.forEach(processId => {
                loadSingleProcessChats(processId)
                    .then(result => {
                        console.log(`✅ Process ${processId} completed, updating UI immediately`);
                        onProcessSuccess(processId, result);
                    })
                    .catch(error => {
                        console.log(`❌ Process ${processId} failed, updating UI immediately`);
                        onProcessError(processId, error.message);
                    });
            });
            
            console.log('🎯 All process requests launched - chats will appear as they load');
        }

        async function loadSingleProcessChats(processId) {
            console.log('📡 Loading chats from process:', processId);

            const messageId = await coreAo.message({
                process: processId,
                tags: [{ name: 'Action', value: 'Info' }],
                signer: createSigner(coreWallet),
                data: ''
            });
            const result = await coreAo.result({
                message: messageId,
                process: processId
            });
            
            if (result && result.Messages && result.Messages.length > 0) {
                const responseMessage = result.Messages[0];
                const dataTag = responseMessage.Tags?.find(tag => tag.name === 'Data');
                const chatsData = dataTag?.value || responseMessage.Data;
                
                if (chatsData && chatsData !== '{}' && chatsData !== 'null') {
                    const processResponse = JSON.parse(chatsData);

                    if (processId === coreUserProcessId && processResponse._contactsData !== undefined) {
                        handleContactsData(processResponse._contactsData, processResponse._contactsStateHash);
                    }

                    const processChats = { ...processResponse };
                    delete processChats._contactsData;
                    delete processChats._contactsStateHash;
                    delete processChats._BUILD_VERSION;
                    delete processChats._MASTER_VERSION;
                    delete processChats._USER_PROCESS_VERSION;
                    delete processChats._FRONTEND_VERSION;

                    const userChats = [];
                    const originalChats = [];

                    Object.keys(processChats).forEach(chatId => {
                        const chat = processChats[chatId];
                        chat.sourceProcessId = processId;
                        
                        let isUserMember = false;
                        if (chat.members && Array.isArray(chat.members)) {
                            isUserMember = chat.members.some(member => member.address === coreUserAddress);
                        }
                        
                        if (isUserMember) {
                            originalChats.push({
                                chatId: chatId,
                                chat: chat
                            });
                            
                            let chatName = 'Unknown Chat';
                            if (chat.nickname && chat.nickname.trim()) {
                                chatName = chat.nickname;
                            } else if (chat.members && Array.isArray(chat.members)) {
                                const otherMembers = chat.members.filter(m => m.address !== coreUserAddress);
                                if (otherMembers.length > 0) {
                                    chatName = `Chat with ${otherMembers[0].address.substring(0, 8)}...`;
                                }
                            }
                            
                            let totalMessageCount = 0;
                            if (chat.messageCounts) {
                                for (const addr in chat.messageCounts) {
                                    totalMessageCount += chat.messageCounts[addr] || 0;
                                }
                            } else if (chat.total_messageCount !== undefined) {
                                totalMessageCount = chat.total_messageCount;
                            }

                            const members = chat.members || [];
                            const chatType = members.length <= 2 ? 'Direct' : 'Group';

                            userChats.push({
                                id: chatId,
                                name: chatName,
                                lastMessage: totalMessageCount > 0 ? `${totalMessageCount} message${totalMessageCount !== 1 ? 's' : ''}` : 'No messages yet',
                                processId: chat.process_id,
                                sourceProcessId: processId,
                                members: members,
                                chatType: chatType,
                                messageCount: totalMessageCount
                            });
                        }
                    });
                    
                    return { status: 'success', chats: userChats, originalChats: originalChats };
                }
            }
            
            return { status: 'success', chats: [] };
        }

        function onProcessSuccess(processId, result) {
            console.log('✅ Process', processId, 'loaded', result.chats.length, 'chats');
            
            updateProcessState(processId, {
                status: 'success',
                chats: result.chats,
                retryCount: 0
            });
            
            chatLoadingState.loadedProcesses++;
            
            if (result.originalChats) {
                result.originalChats.forEach(originalChat => {
                    const chat = {
                        ...originalChat.chat,
                        sourceProcessId: processId
                    };
                    allChatsCache[originalChat.chatId] = chat;
                    setChatRoute(originalChat.chatId, processId);

                    if (chat.total_messageCount !== undefined) {
                        chatServerTotals.set(originalChat.chatId, chat.total_messageCount);
                        storage.set(coreUserAddress, `serverTotal:${originalChat.chatId}`, chat.total_messageCount);
                    }
                });
            }
            
            updateProcessInDOM(processId, result.chats);
            updateLoadingProgress();
            
            const stats = getLoadingStats();
            console.log('📊 Loading progress:', `${stats.success}/${stats.total} successful, ${stats.totalChats} total chats`);
        }

        function onProcessError(processId, error) {
            console.warn('⚠️ Process', processId, 'failed:', error);
            
            const currentState = getProcessState(processId);
            updateProcessState(processId, {
                status: 'error',
                chats: [],
                retryCount: currentState.retryCount
            });
            
            chatLoadingState.loadedProcesses++;
            
            const placeholder = document.querySelector(`[Data-process-id="${processId}"]`);
            if (placeholder) {
                placeholder.outerHTML = createChatPlaceholder(processId, 'error', error);
            }
            
            updateLoadingProgress();
            
            const stats = getLoadingStats();
            console.log('📊 Loading progress:', `${stats.success}/${stats.total} successful, ${stats.error} failed`);
        }

        function updateProcessInDOM(processId, chats) {
            const placeholder = document.querySelector(`[Data-process-id="${processId}"]`);
            if (!placeholder) return;
            
            if (chats.length === 0) {
                placeholder.remove();
            } else {
                const chatHTML = chats.map(chat => `
                    <div class="chat-item" Data-chat-id="${chat.id}">
                        <div class="chat-item-container">
                            <div class="chat-item-avatar">
                                ${chat.name.charAt(0).toUpperCase()}
                            </div>
                            <div class="chat-item-content">
                                <div class="chat-item-name">
                                    ${chat.name}
                                </div>
                                <div class="chat-item-preview">
                                    ${chat.lastMessage}
                                </div>
                                <div class="chat-item-meta">
                                    <span class="chat-item-badge">
                                        ${chat.chatType || 'direct'}
                                    </span>
                                </div>
                            </div>
                        </div>
                    </div>
                `).join('');
                
                placeholder.outerHTML = chatHTML;
                
                attachChatEventListeners();
                
                updateAllChatUnreadCounts();
            }
        }

        function updateLoadingProgress() {
            const progressElement = document.querySelector('.chat-loading-progress');
            if (progressElement) {
                const stats = getLoadingStats();
                const loaded = chatLoadingState.loadedProcesses;
                const total = chatLoadingState.totalProcesses;
                
                if (loaded >= total) {
                    const header = document.querySelector('.chat-loading-header');
                    if (header) header.remove();
                    
                    const hasChats = document.querySelectorAll('.chat-item:not(.loading):not(.error)').length > 0;
                    if (!hasChats) {
                        const chatsList = document.getElementById('chatsList');
                        const hasErrors = document.querySelectorAll('.chat-item.error').length > 0;
                        if (hasErrors) {
                            chatsList.insertAdjacentHTML('beforeend', 
                                `<p class="chat-list-empty">
                                    ${stats.error} of ${stats.total} processes failed to load. Use retry buttons to try again.
                                </p>`
                            );
                        } else {
                            const template = document.getElementById('noChatsYetTemplate');
                            chatsList.appendChild(template.content.cloneNode(true));
                        }
                    }
                    
                    console.log('🎉 Async chat loading completed:', stats);
                } else {
                    progressElement.textContent = `Loading chats... (${loaded}/${total})`;
                    if (stats.success > 0) {
                        progressElement.textContent += ` • ${stats.totalChats} chats found`;
                    }
                }
            }
        }

        function attachChatEventListeners() {
            const chatItems = document.querySelectorAll('.chat-item:not(.loading):not(.error)');
            chatItems.forEach(item => {
                const newItem = item.cloneNode(true);
                item.replaceWith(newItem);

                newItem.addEventListener('click', () => {
                    const chatId = newItem.dataset.chatId;
                    if (chatId) {
                        selectChat(chatId);
                    }
                });
            });
        }

        function addChatToSidebar(chat) {
            const chatsList = document.getElementById('chatsList');
            if (!chatsList) return;

            let chatName = chat.nickname || 'New Chat';
            if (chat.members && chat.members.length <= 2) {
                const otherMember = chat.members.find(m => m.address !== coreUserAddress);
                if (otherMember) {
                    chatName = otherMember.address.substring(0, 12) + '...';
                }
            }

            const chatHTML = `
                <div class="chat-item" Data-chat-id="${chat.id}">
                    <div class="chat-item-container">
                        <div class="chat-item-avatar">
                            ${chatName.charAt(0).toUpperCase()}
                        </div>
                        <div class="chat-item-content">
                            <div class="chat-item-name">
                                ${chatName}
                            </div>
                            <div class="chat-item-preview">
                                No messages yet
                            </div>
                            <div class="chat-item-meta">
                                <span class="chat-item-badge">
                                    ${chat.chat_type === 'group' ? 'Group' : 'Direct'}
                                </span>
                            </div>
                        </div>
                    </div>
                </div>
            `;

            const emptyMessage = chatsList.querySelector('.chat-list-empty');
            if (emptyMessage) {
                emptyMessage.remove();
            }

            const loadingHeader = chatsList.querySelector('.chat-loading-header');
            if (loadingHeader) {
                loadingHeader.remove();
            }

            chatsList.insertAdjacentHTML('afterbegin', chatHTML);

            const newChatItem = chatsList.querySelector(`[Data-chat-id="${chat.id}"]`);
            if (newChatItem) {
                newChatItem.addEventListener('click', () => {
                    selectChat(chat.id);
                });
            }

            updateAllChatUnreadCounts();

            console.log(`✅ Added chat ${chat.id} to sidebar`);
        }

        window.retrySingleProcess = async function(processId) {
            console.log('🔄 Retrying process:', processId);
            
            const state = getProcessState(processId);
            
            const newRetryCount = state.retryCount + 1;
            updateProcessState(processId, {
                status: 'loading',
                retryCount: newRetryCount
            });
            
            const errorElement = document.querySelector(`[Data-process-id="${processId}"]`);
            if (errorElement) {
                errorElement.outerHTML = createChatPlaceholder(processId, 'loading');
            }
            
            console.log(`🔄 Retry attempt ${newRetryCount} for process:`, processId);
            
            const delay = Math.min(1000 * Math.pow(2, newRetryCount - 1), 10000);
            console.log(`⏱️ Waiting ${delay}ms before retry...`);
            await new Promise(resolve => setTimeout(resolve, delay));
            
            try {
                const result = await loadSingleProcessChats(processId);
                onProcessSuccess(processId, result);
            } catch (error) {
                onProcessError(processId, error.message);
            }
        };
        
        function renderChatsList(chats) {
            const chatsList = document.getElementById('chatsList');
            
            if (!chatsList) {
                console.error('chatsList element not found!');
                return;
            }
            
            if (!chats || chats.length === 0) {
                const template = document.getElementById('noChatsAvailableTemplate');
                chatsList.innerHTML = '';
                chatsList.appendChild(template.content.cloneNode(true));
                return;
            }
            
            chatsList.innerHTML = '';
            const template = document.getElementById('chatListItemTemplate');

            chats.forEach(chat => {
                const chatElement = template.content.cloneNode(true);
                const chatItem = chatElement.querySelector('.chat-item');

                chatItem.setAttribute('data-chat-id', chat.id);
                chatElement.querySelector('.chat-item-avatar').textContent = chat.name.charAt(0).toUpperCase();
                chatElement.querySelector('.chat-item-name').textContent = chat.name;
                chatElement.querySelector('.chat-item-preview').textContent = chat.lastMessage;
                chatElement.querySelector('.chat-item-badge').textContent = chat.chatType || 'direct';

                chatsList.appendChild(chatElement);
            });
            
            updateAllChatUnreadCounts();
        }
        
        async function selectChat(chatId) {
            currentChat = chatId;

            currentChatHost = getChatRoute(chatId);
            console.log('📍 Selected chat host:', currentChatHost, 'for chat:', chatId);

            markChatAsRead(chatId);

            updateAllChatUnreadCounts();

            try {
                const chat = allChatsCache[chatId];

                if (chat) {
                    const chatName = chat.nickname || 'New Chat';
                    let subtitle = 'Unknown';

                    if (chat.members && Array.isArray(chat.members)) {
                        const otherMembers = chat.members.filter(m => m.address !== coreUserAddress);

                        if (otherMembers.length === 1) {
                            subtitle = otherMembers[0].address.substring(0, 12) + '...';
                        } else if (otherMembers.length > 1) {
                            subtitle = `${chat.members.length} members`;
                        }
                    }

                    const chatTitleContainer = document.getElementById('chatTitle');
                    const template = document.getElementById('chatTitleTemplate');
                    const content = template.content.cloneNode(true);
                    content.querySelector('.chat-name').textContent = chatName;
                    content.querySelector('.chat-address').textContent = subtitle;

                    chatTitleContainer.innerHTML = '';
                    chatTitleContainer.appendChild(content);
                    const chatOptionsBtn = document.getElementById('chatOptionsBtn');
                    if (chatOptionsBtn && chat.members) {
                        const isOwner = chat.members[0]?.address === coreUserAddress;
                        chatOptionsBtn.style.display = isOwner ? 'block' : 'none';
                    }
                } else {
                    setStatus('chatTitle', `Chat ${chatId}`);
                }
            } catch (error) {
                console.error('Failed to get chat details:', error);
                setStatus('chatTitle', `Chat ${chatId}`);
            }

            document.getElementById('messageInput').disabled = false;
            document.getElementById('sendBtn').disabled = false;

            document.getElementById('refreshBtn').style.display = 'block';
            document.getElementById('updateStatus').style.display = 'block';
            document.getElementById('updateStatus').textContent = 'Updated';

            const chat = allChatsCache[chatId];
            if (!chat || !chat.isNewlyCreated) {
                startAutoRefresh();
            } else {
                console.log(`🆕 Skipping auto-refresh for newly created chat ${chatId} until first message sent`);
            }

            await loadChatMessages(chatId);
        }
        
        
        let autoRefreshTimer = null;
        let autoRefreshCountdown = 20;
        let isWindowFocused = true;
        let isAutoRefreshEnabled = false;
        // Note: chatSendingLocks, chatRefreshLocks, chatReactionStateHashes, reactionIndex,
        // refreshController, chatServerTotals are now declared at the top of the file
        let isQueryingProcesses = false;

        // Helper functions for chat send locks
        function setChatSending(chatId, isSending) {
            if (isSending) {
                if (chatSendingLocks.has(chatId)) {
                    clearTimeout(chatSendingLocks.get(chatId).timeoutId);
                }

                const timeoutId = setTimeout(() => {
                    console.warn(`⚠️ Chat ${chatId} send lock timed out after 30 seconds - force clearing`);
                    chatSendingLocks.delete(chatId);
                }, 30000);

                chatSendingLocks.set(chatId, {
                    timestamp: Date.now(),
                    timeoutId: timeoutId
                });
                console.log(`🔒 Chat ${chatId} locked for sending (with 30s timeout)`);
            } else {
                const lockData = chatSendingLocks.get(chatId);
                if (lockData) {
                    clearTimeout(lockData.timeoutId);
                    const duration = Date.now() - lockData.timestamp;
                    console.log(`🔓 Chat ${chatId} unlocked after sending (${duration}ms)`);
                }
                chatSendingLocks.delete(chatId);
            }
        }

        function isChatSending(chatId) {
            return chatSendingLocks.has(chatId);
        }

        function setChatRefreshing(chatId, isRefreshing) {
            if (isRefreshing) {
                if (chatRefreshLocks.has(chatId)) {
                    clearTimeout(chatRefreshLocks.get(chatId).timeoutId);
                }

                const timeoutId = setTimeout(() => {
                    console.warn(`⚠️ Chat ${chatId} refresh lock timed out after 30 seconds - force clearing`);
                    chatRefreshLocks.delete(chatId);
                }, 30000);

                chatRefreshLocks.set(chatId, {
                    isRefreshing: true,
                    timestamp: Date.now(),
                    timeoutId: timeoutId
                });
                console.log(`🔒 Chat ${chatId} locked for refreshing (with 30s timeout)`);

                if (chatId === currentChat) {
                    updateAutoRefreshStatus();
                }
            } else {
                const lockData = chatRefreshLocks.get(chatId);
                if (lockData) {
                    clearTimeout(lockData.timeoutId);
                    const duration = Date.now() - lockData.timestamp;
                    console.log(`🔓 Chat ${chatId} unlocked after refreshing (${duration}ms)`);
                }
                chatRefreshLocks.delete(chatId);

                if (chatId === currentChat) {
                    updateAutoRefreshStatus();
                }
            }
        }

        function isChatRefreshing(chatId) {
            return chatRefreshLocks.has(chatId) && chatRefreshLocks.get(chatId).isRefreshing;
        }

        function clearStuckSendLocks() {
            if (chatSendingLocks.size > 0) {
                console.log(`🧹 Clearing ${chatSendingLocks.size} potentially stuck send locks`);
                for (const lockData of chatSendingLocks.values()) {
                    clearTimeout(lockData.timeoutId);
                }
                chatSendingLocks.clear();
            }
        }

        function getReqKey(chatId, chat) {
            if (!chat) return null;
            const processId = chat.sourceProcessId || chatRoute[chatId] || '';
            const stateHash = chat.stateHash || '';
            return `${processId}:${chatId}:${stateHash}`;
        }

        async function refreshChat(chatId) {
            try {
                const chat = allChatsCache[chatId];
                if (!chat) {
                    console.warn(`⚠️ Chat ${chatId} not found in cache, skipping refresh`);
                    return;
                }

                const processId = chat.sourceProcessId || chatRoute[chatId];
                if (!processId) {
                    console.warn(`⚠️ No process ID for chat ${chatId}, skipping refresh`);
                    return;
                }

                if (!refreshController.has(chatId)) {
                    refreshController.set(chatId, {
                        inFlight: false,
                        timer: null,
                        lastStateHash: '',
                        stuck: false,
                        reqKey: '',
                        backoffMs: 0,
                        lastAttempt: 0
                    });
                }
                const controller = refreshController.get(chatId);

                const now = Date.now();
                if (controller.backoffMs > 0 && (now - controller.lastAttempt) < controller.backoffMs) {
                    console.log(`⏭️ Skipping refresh for ${chatId} (backoff: ${controller.backoffMs}ms)`);
                    return;
                }

                const reqKey = getReqKey(chatId, chat);
                if (!reqKey) {
                    console.warn(`⚠️ Could not compute reqKey for ${chatId}`);
                    return;
                }

                if (controller.inFlight && controller.reqKey === reqKey) {
                    console.log(`⏭️ Skipping duplicate dryrun for ${chatId} (reqKey: ${reqKey})`);
                    return;
                }

                // Mark as in-flight
                controller.inFlight = true;
                controller.reqKey = reqKey;
                controller.lastAttempt = now;
                controller.stuck = false;

                console.log(`🔄 Refreshing chat ${chatId} (processId: ${processId})`);

                const timeoutId = setTimeout(() => {
                    if (controller.inFlight) {
                        controller.stuck = true;
                        console.warn(`⚠️ Chat ${chatId} dryrun exceeded 8s - marked stuck`);
                    }
                }, 8000);

                try {
                    const messageId = await coreAo.message({
                        process: processId,
                        tags: [{ name: 'Action', value: 'Info' }],
                        signer: createSigner(coreWallet),
                        data: ''
                    });
                    const result = await coreAo.result({
                        message: messageId,
                        process: processId
                    });

                    clearTimeout(timeoutId);

                    if (result && result.Messages && result.Messages.length > 0) {
                        const responseMessage = result.Messages[0];
                        const dataTag = responseMessage.Tags?.find(tag => tag.name === 'Data');
                        const chatsData = dataTag?.value || responseMessage.Data;

                        if (chatsData && chatsData !== '{}' && chatsData !== 'null') {
                            const processChats = JSON.parse(chatsData);

                            Object.keys(processChats).forEach(cId => {
                                if (cId.startsWith('_contacts') || cId === '_contactsData' || cId === '_contactsStateHash' ||
                                    cId === '_BUILD_VERSION' || cId === '_MASTER_VERSION' ||
                                    cId === '_USER_PROCESS_VERSION' || cId === '_FRONTEND_VERSION') {
                                    return; // Skip metadata
                                }
                                const chat = processChats[cId];
                                chat.sourceProcessId = processId;
                                allChatsCache[cId] = chat;

                                if (chat.total_messageCount !== undefined) {
                                    chatServerTotals.set(cId, chat.total_messageCount);
                                    storage.set(coreUserAddress, `serverTotal:${cId}`, chat.total_messageCount);
                                    console.log(`📊 Updated serverTotal for chat ${cId}: ${chat.total_messageCount}`);
                                }
                            });

                            console.log(`✅ Refreshed chat ${chatId}`);

                            if (chatId === currentChat) {
                                await loadChatMessages(chatId);
                            }

                            updateAllChatUnreadCounts();

                            controller.backoffMs = 0;
                        }
                    }

                } catch (error) {
                    clearTimeout(timeoutId);
                    console.warn(`⚠️ Refresh failed for ${chatId}:`, error);

                    controller.backoffMs = Math.min((controller.backoffMs || 1000) * 2, 60000);
                    console.log(`⏱️ Backoff for ${chatId}: ${controller.backoffMs}ms`);

                } finally {
                    controller.inFlight = false;
                    controller.reqKey = '';
                }

            } catch (error) {
                console.error(`❌ Error in refreshChat for ${chatId}:`, error);
            }
        }

        // ===== REFRESH ALL CHATS =====
        async function refreshAllChats() {
            try {
                if (!coreAllUserProcesses || (coreAllUserProcesses.owned.length === 0 && coreAllUserProcesses.recipient.length === 0)) {
                    console.warn('⚠️ No processes available for refresh');
                    return;
                }

                const allProcessIds = [...coreAllUserProcesses.owned, ...coreAllUserProcesses.recipient];
                console.log('🔄 Refreshing all chats from', allProcessIds.length, 'processes');

                // Strategy 1: Refresh known chats using existing refreshChat()
                const knownChatRefreshes = Object.keys(allChatsCache)
                    .filter(chatId => !chatId.startsWith('_')) // Skip metadata
                    .map(chatId => refreshChat(chatId).catch(err => {
                        console.warn(`⚠️ Failed to refresh chat ${chatId}:`, err);
                    }));

                // Strategy 2: Query all processes to discover NEW chats
                const processQueries = allProcessIds.map(async (processId) => {
                    try {
                        const messageId = await coreAo.message({
                            process: processId,
                            tags: [{ name: 'Action', value: 'Info' }],
                            signer: createSigner(coreWallet),
                            data: ''
                        });

                        const result = await coreAo.result({
                            message: messageId,
                            process: processId
                        });

                        if (result?.Messages?.[0]) {
                            const dataTag = result.Messages[0].Tags?.find(tag => tag.name === 'Data');
                            const chatsData = dataTag?.value || result.Messages[0].Data;

                            if (chatsData && chatsData !== '{}' && chatsData !== 'null') {
                                const processChats = JSON.parse(chatsData);

                                // Handle contacts data if from user's process
                                if (processId === coreUserProcessId && processChats._contactsData !== undefined) {
                                    handleContactsData(processChats._contactsData, processChats._contactsStateHash);
                                }

                                // Add new chats to cache
                                Object.keys(processChats).forEach(chatId => {
                                    if (chatId.startsWith('_contacts') || chatId.startsWith('_BUILD') ||
                                        chatId.startsWith('_MASTER') || chatId.startsWith('_USER') ||
                                        chatId.startsWith('_FRONTEND')) {
                                        return; // Skip metadata
                                    }

                                    const chat = processChats[chatId];
                                    chat.sourceProcessId = processId;
                                    allChatsCache[chatId] = chat;

                                    if (chat.total_messageCount !== undefined) {
                                        chatServerTotals.set(chatId, chat.total_messageCount);
                                        storage.set(coreUserAddress, `serverTotal:${chatId}`, chat.total_messageCount);
                                    }
                                });
                            }
                        }
                    } catch (error) {
                        console.warn(`⚠️ Failed to query process ${processId}:`, error);
                    }
                });

                // Execute both strategies in parallel
                await Promise.all([...knownChatRefreshes, ...processQueries]);

                console.log('✅ All chats refreshed');
            } catch (error) {
                console.error('❌ Failed to refresh all chats:', error);
                throw error;
            }
        }

        document.getElementById('refreshBtn').addEventListener('click', async () => {
            try {
                if (currentChat && isChatRefreshing(currentChat)) {
                    console.log('⏳ Manual refresh skipped - current chat is already refreshing:', currentChat);
                    setStatus('updateStatus', 'Already refreshing...');
                    return;
                }

                setStatus('updateStatus', 'Checking...');
                document.getElementById('refreshBtn').disabled = true;

                try {
                    if (isQueryingProcesses) {
                        console.log('⏳ Manual refresh skipped - processes already being queried');
                        setStatus('updateStatus', 'Already checking...');
                    } else {
                        isQueryingProcesses = true;
                        if (currentChat) {
                            setChatRefreshing(currentChat, true);
                        }
                        try {
                            // Use new refreshAllChats function
                            await refreshAllChats();

                            // refreshAllChats already updates allChatsCache
                            detectAndAddNewChats();
                            updateAllChatUnreadCounts();
                        } finally {
                            isQueryingProcesses = false;
                            if (currentChat) {
                                setChatRefreshing(currentChat, false);
                            }
                        }
                    }
                } catch (error) {
                    console.error('Failed to refresh global cache:', error);
                    isQueryingProcesses = false;
                    if (currentChat) {
                        setChatRefreshing(currentChat, false);
                    }
                }

                if (currentChat) {
                    const chat = allChatsCache[currentChat];
                    if (chat) {
                        setStatus('updateStatus', 'Loading...');
                        await loadChatMessages(currentChat);
                        setStatus('updateStatus', 'Updated');
                    }

                    resetAutoRefreshCountdown();
                } else {
                    setStatus('updateStatus', 'Updated');
                }

            } catch (error) {
                console.error('Refresh failed:', error);
                setStatus('updateStatus', 'Error');

                if (currentChat) {
                    setChatRefreshing(currentChat, false);
                }
            } finally {
                document.getElementById('refreshBtn').disabled = false;
            }
        });
        
        document.getElementById('refreshBtn').addEventListener('mouseenter', function() {
            this.style.color = 'var(--primary)';
            this.style.transform = 'scale(1.1)';
        });
        
        document.getElementById('refreshBtn').addEventListener('mouseleave', function() {
            this.style.color = 'var(--text-secondary)';
            this.style.transform = 'scale(1)';
        });
        
        document.addEventListener('visibilitychange', function() {
            isWindowFocused = document.visibilityState === 'visible';
            updateAutoRefreshStatus();
        });
        
        function startAutoRefresh() {
            console.log('startAutoRefresh() called', { autoRefreshTimer, currentChat });

            // Stop any existing timer first to avoid stale timers
            if (autoRefreshTimer) {
                console.log('startAutoRefresh: stopping existing timer before restart', autoRefreshTimer);
                clearInterval(autoRefreshTimer);
                autoRefreshTimer = null;
            }

            if (currentChat) {
                const chat = allChatsCache[currentChat];
                if (chat && chat.isNewlyCreated) {
                    console.log(`🆕 Skipping auto-refresh start for newly created chat ${currentChat}`);
                    return;
                }
            }

            isAutoRefreshEnabled = true;

            // Set countdown BEFORE updating UI
            if (!currentChat || !isChatRefreshing(currentChat)) {
                autoRefreshCountdown = 20;
            }

            // Now update UI to show the countdown
            updateAutoRefreshStatus();

            const sessionId = currentSession.sessionId;
            console.log('startAutoRefresh: creating tracked interval', { sessionId, autoRefreshCountdown });
            autoRefreshTimer = setTrackedInterval(() => {
                const messageInput = document.getElementById('messageInput');
                const isTyping = messageInput && document.activeElement === messageInput;

                // Debugging: log each tick to diagnose countdown behavior
                console.debug(`AutoRefresh tick: focused=${isWindowFocused} typing=${isTyping} currentChat=${currentChat} countdown=${autoRefreshCountdown}`);

                if (isWindowFocused && !isTyping && currentChat) {
                    if (!isChatRefreshing(currentChat)) {
                        autoRefreshCountdown--;
                    }
                    updateAutoRefreshStatus();

                    if (autoRefreshCountdown <= 0 && (!currentChat || !isChatRefreshing(currentChat))) {
                        performAutoRefresh();
                    }
                }
            }, 1000, sessionId);
        }
        
        function stopAutoRefresh() {
            if (autoRefreshTimer) {
                clearInterval(autoRefreshTimer);
                autoRefreshTimer = null;
            }
            isAutoRefreshEnabled = false;
            updateAutoRefreshStatus();
        }
        
        function resetAutoRefreshCountdown() {
            if (!currentChat || !isChatRefreshing(currentChat)) {
                autoRefreshCountdown = 20;
                updateAutoRefreshStatus();
            }
        }
        
        async function performAutoRefresh() {
            try {
                if (isQueryingProcesses) {
                    console.log('⏳ Auto-refresh skipped - processes already being queried');
                    return;
                }

                isQueryingProcesses = true;
                setStatus('updateStatus', 'Refreshing chats...');

                const refreshPromises = Object.keys(allChatsCache).map(chatId => {
                    return refreshChat(chatId).catch(err => {
                        console.warn(`⚠️ Refresh failed for ${chatId}:`, err);
                    });
                });

                await Promise.all(refreshPromises);

                detectAndAddNewChats();
                updateAllChatUnreadCounts();

                setStatus('updateStatus', 'Updated');
            } catch (error) {
                console.error('Auto-refresh failed:', error);
                setStatus('updateStatus', 'Auto-refresh error');
            } finally {
                isQueryingProcesses = false;

                autoRefreshCountdown = 20;
                updateAutoRefreshStatus();
            }
        }
        
        function updateAutoRefreshStatus() {
            const statusElement = document.getElementById('updateStatus');
            if (!statusElement || !isAutoRefreshEnabled) return;
            
            if (!isWindowFocused) {
                statusElement.textContent = 'Paused (tab hidden)';
                statusElement.style.color = 'var(--text-secondary)';
            } else if (currentChat && isChatSending(currentChat)) {
                statusElement.textContent = 'Sending message...';
                statusElement.style.color = 'var(--warning)';
            } else if (currentChat && isChatRefreshing(currentChat)) {
                statusElement.textContent = 'Refreshing...';
                statusElement.style.color = 'var(--primary)';
            } else if (autoRefreshCountdown > 0) {
                statusElement.textContent = `Auto-refresh in ${autoRefreshCountdown}s`;
                statusElement.style.color = 'var(--text-secondary)';
            } else {
                statusElement.textContent = 'Refreshing...';
                statusElement.style.color = 'var(--primary)';
            }
        }
        
        async function loadChatMessages(chatId) {
            try {
                console.log('🔄 Loading chat messages with dual message object system');

                const chat = allChatsCache[chatId];
                if (!chat) {
                    console.log('❌ Chat not found in cache');
                    await renderMessages([]);
                    return;
                }

                console.log('📦 Loading with dual message format (race condition free)');
                await loadDualMessageChat(chatId, chat);

                resetAutoRefreshCountdown();

            } catch (error) {
                console.error('Failed to load chat messages:', error);
                await renderMessages([]);
            }
        }

        async function handleReactionSync(chatId, chat, allMessages) {
            try {
                const reactionsKey = `reactions_${chatId}`;
                const stateHashKey = `reactionsStateHash_${chatId}`;

                const serverReactions = chat.reactions || [];
                const serverStateHash = chat.reactionsStateHash || '';

                const cachedReactionsStr = localStorage.getItem(reactionsKey);
                const cachedStateHash = localStorage.getItem(stateHashKey);

                let finalReactions = [];

                if (cachedStateHash && cachedStateHash.startsWith('local_')) {
                    console.log('🔄 Merging server reactions with local cache');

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
                                console.log('📤 Local reaction not yet on server:', localReaction);
                                finalReactions.push(localReaction);
                            }
                        });
                    }

                    localStorage.setItem(stateHashKey, serverStateHash);
                    localStorage.setItem(reactionsKey, JSON.stringify(finalReactions));

                } else if (cachedStateHash === serverStateHash && cachedReactionsStr) {
                    console.log('✅ Reaction cache is current, using cached Data');
                    finalReactions = JSON.parse(cachedReactionsStr);

                } else {
                    console.log('🔄 Updating reaction cache from server');
                    finalReactions = serverReactions;
                    localStorage.setItem(reactionsKey, JSON.stringify(finalReactions));
                    localStorage.setItem(stateHashKey, serverStateHash);
                }

                mergeReactionsWithMessages(allMessages, finalReactions);

                console.log(`📊 Reaction sync complete: ${finalReactions.length} reactions merged`);

            } catch (error) {
                console.error('❌ Failed to sync reactions:', error);
            }
        }


        async function loadDualMessageChat(chatId, chat) {
            try {
                const isCurrentlySending = isChatSending(chatId);

                if (isCurrentlySending) {
                    console.log('⏳ Chat is sending - loading cached messages only (no server refresh):', chatId);
                } else {
                    console.log('🎯 Loading multi-user chat:', chatId);
                }

                if (!chat.messages) {
                    chat.messages = {};
                }
                if (!chat.stateHashes) {
                    chat.stateHashes = {};
                }
                if (!chat.messageCounts) {
                    chat.messageCounts = {};
                }

                const isMember = chat.members && chat.members.some(m => m.address === coreUserAddress);
                if (!isMember) {
                    console.error('❌ Current user not found in chat members');
                    await renderMessages([]);
                    return;
                }

                console.log('👤 Current user is a member of chat');
                console.log('📊 Members:', chat.members?.map(m => `${m.address}: ${chat.messageCounts[m.address] || 0} messages`).join(', '));

                let ownMessages = [];
                let allOtherMessages = []; // Collect messages from all other members

                const ownMessagesKey = `ownMessages_${chatId}`;
                const ownStateHashKey = `ownStateHash_${chatId}`;
                const storedOwnMessages = storage.get(coreUserAddress, ownMessagesKey);
                const storedStateHash = storage.get(coreUserAddress, ownStateHashKey);

                const currentStateHash = chat.stateHashes[coreUserAddress] || '';
                
                if (storedOwnMessages && storedStateHash) {
                    try {
                        ownMessages = storedOwnMessages; // Already parsed by storage.get()
                        ownMessages = ownMessages.map(msg => ({
                            ...msg,
                            deliveryStatus: 'sent'
                        }));

                        const existingPendingMessages = ownMessagesCache[chatId]?.filter(msg =>
                            msg.deliveryStatus === 'sending' &&
                            !ownMessages.find(stored => stored.id === msg.id)
                        ) || [];

                        ownMessagesCache[chatId] = [...ownMessages, ...existingPendingMessages];

                        if (existingPendingMessages.length > 0) {
                            console.log(`🔀 Preserved ${existingPendingMessages.length} pending messages during cache load for chat ${chatId}`);
                        }
                        console.log(`✅ Loaded ${ownMessages.length} own messages from localStorage (no signature needed)`);
                        
                        if (!isCurrentlySending && storedStateHash !== currentStateHash) {
                            console.log(`🔄 State hash mismatch. Stored: ${storedStateHash}, Server: ${currentStateHash}. Refreshing...`);
                            throw new Error('State hash mismatch - need to refresh from server');
                        } else if (isCurrentlySending) {
                            console.log(`⏳ Skipping state hash check during send - using cached messages`);
                        }
                    } catch (parseError) {
                        console.error('❌ Failed to parse stored own messages or need refresh:', parseError);
                        
                        const fallbackMessages = ownMessages || [];

                        if (!isCurrentlySending) {
                            console.log('🔐 Decrypting your messages from server');
                            const ownMessageObject = chat.messages[coreUserAddress];
                        if (ownMessageObject && ownMessageObject.length > 0) {
                            try {
                                ownMessages = await decryptMessageObject(ownMessageObject[0], 'own', chatId, chat);

                                ownMessages = ownMessages.map(msg => ({
                                    ...msg,
                                    deliveryStatus: 'sent'
                                }));

                                storage.set(coreUserAddress, ownMessagesKey, ownMessages);
                                storage.set(coreUserAddress, ownStateHashKey, currentStateHash);

                                const existingPendingMessages = ownMessagesCache[chatId]?.filter(msg =>
                                    msg.deliveryStatus === 'sending' &&
                                    !ownMessages.find(stored => stored.id === msg.id)
                                ) || [];
                                ownMessagesCache[chatId] = [...ownMessages, ...existingPendingMessages];

                            } catch (decryptError) {
                                console.error('❌ Failed to decrypt from server, using cached messages:', decryptError);
                                ownMessages = fallbackMessages;
                            }
                        } else {
                            ownMessages = fallbackMessages;
                        }
                        } else {
                            console.log('⏳ Using fallback messages during send - skipping server decryption');
                            ownMessages = fallbackMessages;
                        }
                    }
                } else {
                    if (!isCurrentlySending) {
                        console.log('🔐 Decrypting your messages from server (first time setup)');

                        const ownMessageObject = chat.messages[coreUserAddress];
                    if (ownMessageObject && ownMessageObject.length > 0) {
                        ownMessages = await decryptMessageObject(ownMessageObject[0], 'own', chatId, chat);

                        ownMessages = ownMessages.map(msg => ({
                            ...msg,
                            deliveryStatus: 'sent'
                        }));
                        storage.set(coreUserAddress, ownMessagesKey, ownMessages);
                        storage.set(coreUserAddress, ownStateHashKey, currentStateHash);

                        const existingPendingMessages = ownMessagesCache[chatId]?.filter(msg =>
                            msg.deliveryStatus === 'sending' &&
                            !ownMessages.find(stored => stored.id === msg.id)
                        ) || [];
                        ownMessagesCache[chatId] = [...ownMessages, ...existingPendingMessages];

                    }
                    } else {
                        console.log('⏳ First time setup skipped during send - using empty messages');
                        ownMessages = [];
                    }
                }
                
                const otherMembers = chat.members.filter(m => m.address !== coreUserAddress);

                for (const member of otherMembers) {
                    const memberAddress = member.address;
                    const memberMessagesKey = `memberMessages_${chatId}_${memberAddress}`;
                    const memberStateHashKey = `memberStateHash_${chatId}_${memberAddress}`;
                    const storedMemberMessages = storage.get(coreUserAddress, memberMessagesKey);
                    const storedMemberStateHash = storage.get(coreUserAddress, memberStateHashKey);

                    const currentMemberStateHash = chat.stateHashes[memberAddress] || '';

                    let memberMessages = [];

                    if (storedMemberMessages && storedMemberStateHash && currentMemberStateHash) {
                        try {
                            memberMessages = storedMemberMessages; // Already parsed by storage.get()

                            console.log(`📋 Member ${memberAddress} messages from cache:`);
                            console.log('  - Cached messages count:', memberMessages?.length || 0);
                            console.log('  - Stored state hash:', storedMemberStateHash);
                            console.log('  - Current state hash:', currentMemberStateHash);

                            memberMessages = memberMessages.map(msg => ({
                                ...msg,
                                deliveryStatus: 'sent'
                            }));

                            if (storedMemberStateHash !== currentMemberStateHash) {
                                console.log(`🔄 State hash mismatch for ${memberAddress}. Refreshing...`);
                                throw new Error('State hash mismatch - need to refresh');
                            }

                            const serverMemberMessageCount = chat.messageCounts[memberAddress] || 0;
                            if (memberMessages.length === 0 && serverMemberMessageCount > 0) {
                                console.log(`🔄 Empty cache but server shows ${serverMemberMessageCount} messages. Forcing refresh...`);
                                throw new Error('Empty cache with server messages - need to refresh');
                            }

                            allOtherMessages.push(...memberMessages);
                            continue; // Skip to next member
                        } catch (parseError) {
                            console.warn(`❌ Cache error for ${memberAddress}:`, parseError);
                        }
                    }

                    console.log(`🔐 Decrypting ${memberAddress} messages from server`);
                    const memberMessageObject = chat.messages[memberAddress];

                    if (memberMessageObject && memberMessageObject.length > 0) {
                        try {
                            memberMessages = await decryptMessageObject(memberMessageObject[0], 'recipient', chatId, chat);
                            console.log(`✅ Successfully decrypted ${memberMessages?.length || 0} messages from ${memberAddress}`);

                            hideWalletApprovalOverlay();

                            memberMessages = memberMessages.map(msg => ({
                                ...msg,
                                deliveryStatus: 'sent'
                            }));

                            storage.set(coreUserAddress, memberMessagesKey, memberMessages);
                            storage.set(coreUserAddress, memberStateHashKey, currentMemberStateHash);

                            allOtherMessages.push(...memberMessages);

                        } catch (decryptError) {
                            console.error(`❌ Failed to decrypt ${memberAddress} messages:`, decryptError);
                            hideWalletApprovalOverlay();
                        }
                    } else {
                        console.log(`📭 No messages from ${memberAddress}`);
                    }
                } // End of for loop

                let allMessages = mergeMessagesChronologically(ownMessages, allOtherMessages);
                console.log(`🔀 Merged ${allMessages.length} total messages (${ownMessages.length} own + ${allOtherMessages.length} others)`);

                if (ownMessagesCache[chatId]) {
                    const pendingMessages = ownMessagesCache[chatId].filter(msg =>
                        msg.deliveryStatus === 'sending' &&
                        !allMessages.find(existing => existing.id === msg.id) &&
                        msg.id && msg.content // Validate message structure
                    );

                    if (pendingMessages.length > 0) {
                        if (isCurrentlySending) {
                            console.log(`⏳ Including ${pendingMessages.length} pending messages from ownMessagesCache (chat is sending)`);
                        } else {
                            console.log(`🔍 Found ${pendingMessages.length} orphaned pending messages, including them for consistency`);
                        }

                        allMessages = [...allMessages, ...pendingMessages];
                        console.log(`🔀 Updated merged messages: ${allMessages.length} total (including pending)`);
                    }
                }

                displayMessagesCache[chatId] = allMessages;

                await renderMessages(allMessages);

                hydrateReactions(chatId, chat);

            } catch (error) {
                console.error('❌ Failed to load dual message chat:', error);
                await renderMessages([]);
            }
        }

        async function decryptMessageObject(messageObjectInput, type, chatId, chat) {
            try {
                const encryptedPackage = typeof messageObjectInput === 'string'
                    ? JSON.parse(messageObjectInput)
                    : messageObjectInput;

                if (!encryptedPackage.encryptedMessages || encryptedPackage.encryptedMessages === '') {
                    return []; // Empty message object
                }

                console.log(`🔓 Decrypting ${type} message object...`);
                const decryptedMessages = await coreHybridCrypto.decryptChatMessages(
                    encryptedPackage,
                    coreUserAddress,
                    chatId,
                    chat,
                    assertCurrentWalletOwnsSession,
                    storage,
                    showToast,
                    showWalletApprovalOverlay,
                    hideWalletApprovalOverlay,
                    currentSession,
                    walletType,
                    startNewSession
                );
                return decryptedMessages || [];
            } catch (error) {
                console.error(`❌ Failed to decrypt ${type} messages:`, error);
                return [];
            }
        }

        function mergeMessagesChronologically(ownMessages, recipientMessages) {
            try {
                const allMessages = [...(ownMessages || []), ...(recipientMessages || [])];
                
                // Sort by timestamp
                allMessages.sort((a, b) => {
                    const timestampA = a.timestamp || 0;
                    const timestampB = b.timestamp || 0;
                    return timestampA - timestampB;
                });
                
                console.log(`🔀 Merged messages: ${ownMessages?.length || 0} own + ${recipientMessages?.length || 0} recipient = ${allMessages.length} total`);
                
                return allMessages;
            } catch (error) {
                console.error('❌ Failed to merge messages:', error);
                return [...(ownMessages || []), ...(recipientMessages || [])];
            }
        }
        
        function smartUpdateMessages(messagesContainer, newMessages, currentChatId) {
            const existingElements = messagesContainer.querySelectorAll('[Data-message-id]');
            const existingIds = new Set();

            existingElements.forEach(element => {
                const messageId = element.getAttribute('Data-message-id');
                if (messageId) existingIds.add(messageId);
            });

            let hasNewMessages = false;
            newMessages.forEach(msg => {
                if (!existingIds.has(msg.id)) {
                    hasNewMessages = true;
                }
            });

            const currentChat = allChatsCache[currentChatId];
            const currentReactionStateHash = currentChat?.reactionsStateHash || '';
            const lastKnownStateHash = chatReactionStateHashes.get(currentChatId) || '';
            const hasReactionChanges = currentReactionStateHash !== lastKnownStateHash;

            if (hasReactionChanges) {
                console.log('🎭 Reaction state changed, forcing rebuild:', {
                    current: currentReactionStateHash,
                    last: lastKnownStateHash
                });
                chatReactionStateHashes.set(currentChatId, currentReactionStateHash);
                return false; // Force rebuild due to reaction changes
            }

            if (!hasNewMessages && existingElements.length === newMessages.length) {
                console.log('📊 No message changes detected, skipping rebuild to prevent blinking');
                return true; // Indicates we skipped rebuild
            }

            console.log(`🔄 Messages changed: ${newMessages.length} total, ${hasNewMessages ? 'has new' : 'no new'} messages`);
            chatReactionStateHashes.set(currentChatId, currentReactionStateHash);
            return false; // Indicates we should rebuild
        }

        // Helper: Get recipient address for a 1:1 chat (fallbacks to message history)
        async function getRecipientAddress(chatId) {
            try {
                const chat = allChatsCache[chatId];

                if (chat && chat.members) {
                    const otherMember = chat.members.find(m => m.address !== coreUserAddress);
                    return otherMember ? otherMember.address : null;
                }

                // Fallback: inspect display cache
                if (!chat && displayMessagesCache[chatId] && displayMessagesCache[chatId].length > 0) {
                    for (const msg of displayMessagesCache[chatId]) {
                        if (msg.sender && msg.sender !== coreUserAddress) {
                            return msg.sender;
                        }
                    }
                }
            } catch (error) {
                console.error('Failed to get recipient address:', error);
            }
            return null;
        }

        async function renderMessages(messages) {
            const messagesContainer = document.getElementById('messages');
            const currentChatId = currentChat;
            
            let decryptedMessages = [];
            
            if (messages && messages.length === 1 && typeof messages[0] === 'string') {
                
                try {
                    const packageData = JSON.parse(messages[0]);
                    
                    // NEW: Dual message format (already decrypted and merged)
                    if (packageData.encryptedMessages === 'dual_message_format') {
                        console.log('📦 Using pre-decrypted dual message format');
                        decryptedMessages = displayMessagesCache[currentChatId] || [];

                        decryptedMessages = decryptedMessages.map(msg => ({
                            ...msg,
                            deliveryStatus: msg.deliveryStatus === 'sending' ? 'sending' : 'sent',
                            decrypted: (msg.sender !== coreUserAddress) ? 'yes' : (msg.decrypted || 'no')
                        }));
                        
                    }
                    // LEGACY: Single encrypted package format
                    else if (packageData.encryptedMessages && packageData.encryptedMessages !== '') {
                        console.log('📜 Decrypting your messages');
                        
                        showWalletApprovalOverlay('Please authorize to decrypt your messages...');
                        
                        decryptedMessages = await coreHybridCrypto.decryptChatMessages(
                            packageData,
                            coreUserAddress,
                            null,
                            null,
                            assertCurrentWalletOwnsSession,
                            storage,
                            showToast,
                            showWalletApprovalOverlay,
                            hideWalletApprovalOverlay,
                            currentSession,
                            walletType,
                            startNewSession
                        );
                        
                        decryptedMessages = decryptedMessages.map(msg => ({
                            ...msg,
                            deliveryStatus: 'sent',
                            decrypted: (msg.sender !== coreUserAddress) ? 'yes' : (msg.decrypted || 'no')
                        }));
                        
                        displayMessagesCache[currentChatId] = decryptedMessages;
                        
                    }
                    
                } catch (decryptError) {
                    console.error('Failed to decrypt chat messages:', decryptError);
                    decryptedMessages = [{
                        id: 'error',
                        content: '🔐 Encrypted chat - decryption failed',
                        sender: 'system',
                        timestamp: Date.now() / 1000
                    }];
                }
            } else if (displayMessagesCache[currentChatId] && displayMessagesCache[currentChatId].length > 0) {
                decryptedMessages = displayMessagesCache[currentChatId];
            } else {
                decryptedMessages = messages || [];
            }
            
            const shouldSkipRebuild = smartUpdateMessages(messagesContainer, decryptedMessages, currentChatId);
            if (shouldSkipRebuild) {
                return;
            }

            const scrollPosition = messagesContainer.scrollTop;
            const isScrolledToBottom = messagesContainer.scrollHeight - messagesContainer.clientHeight <= messagesContainer.scrollTop + 1;

            messagesContainer.innerHTML = decryptedMessages.map((msg, index) => {
                const isSentByUser = msg.sender === coreUserAddress;
                const deliveryStatus = msg.deliveryStatus || 'sent';
                
                let statusIcon = '';
                let statusColor = '';
                if (isSentByUser) {
                    // Default to 'sent' for loaded messages, only override for active sending
                    if (deliveryStatus === 'sending') {
                        statusIcon = '&#128336;'; // Clock
                        statusColor = '#999';
                    } else if (deliveryStatus === 'verifying') {
                        statusIcon = '&#8987;'; // Hourglass
                        statusColor = '#ff9800';
                    } else if (deliveryStatus === 'conflict') {
                        statusIcon = `<span onclick="resendMessage('${msg.id || index}')" class="message-resend">Resend</span>`;
                        statusColor = '#2196f3';
                    } else if (deliveryStatus === 'failed') {
                        statusIcon = '&#9888;'; // Warning triangle
                        statusColor = '#f44336';
                    } else {
                        // Default case - includes 'sent' and any undefined status
                        statusIcon = '&#9989;'; // White checkmark in green square
                        statusColor = '#4caf50';
                    }
                }
                
                return `
                <div class="message ${isSentByUser ? 'sent' : 'other'}" Data-message-id="${msg.id || index}">
                    <div class="message-content ${isSentByUser ? 'sent' : 'received'}">
                        <div class="message-sender">
                            ${msg.sender.slice(0, 8)}...
                        </div>
                        <div>${msg.content}</div>
                        <div class="message-meta">
                            <span>${new Date(msg.timestamp * 1000).toLocaleTimeString()}</span>
                            ${statusIcon ? `<span class="message-status" style="color: ${statusColor};">${statusIcon}</span>` : ''}
                        </div>
                        <div class="message-reactions" id="reactions-${msg.id || index}">
                            ${renderMessageReactions(msg.reactions || [], msg.id || index, isSentByUser)}
                        </div>
                        ${!isSentByUser ? `<button class="message-react-btn" onclick="openEmojiPicker('${msg.id || index}')">
                            😊
                        </button>` : ''}
                    </div>
                </div>
                `;
            }).join('');

            if (isScrolledToBottom) {
                // User was at bottom, keep them at bottom (new message behavior)
                messagesContainer.scrollTop = messagesContainer.scrollHeight;
            } else {
                // User was reading older messages, preserve their position
                messagesContainer.scrollTop = scrollPosition;
            }
        }
        
        function updateMessageStatus(messageId, status) {
            const messageElement = document.querySelector(`[Data-message-id="${messageId}"]`);
            if (messageElement) {
                const statusElement = messageElement.querySelector('span:last-child');
                if (statusElement) {
                    if (status === 'sending') {
                        statusElement.innerHTML = '&#128336;'; // Clock
                        statusElement.style.color = '#999';
                    } else if (status === 'verifying') {
                        statusElement.innerHTML = '&#8987;'; // Hourglass - waiting for verification
                        statusElement.style.color = '#ff9800';
                    } else if (status === 'sent') {
                        statusElement.innerHTML = '&#9989;'; // White checkmark in green square - verified
                        statusElement.style.color = '#4caf50';
                    } else if (status === 'conflict') {
                        statusElement.innerHTML = '<span onclick="resendMessage(\'' + messageId + '\')" class="message-resend">Resend</span>';
                        statusElement.style.color = '#2196f3'; // Blue color like a link
                    } else if (status === 'failed') {
                        statusElement.innerHTML = '&#9888;'; // Warning triangle - failed
                        statusElement.style.color = '#f44336';
                    }
                }
            }

            if (status === 'failed') {
                for (const [chatId, messages] of Object.entries(ownMessagesCache)) {
                    const messageIndex = messages.findIndex(msg => msg.id === messageId);
                    if (messageIndex !== -1) {
                        ownMessagesCache[chatId][messageIndex].deliveryStatus = 'failed';

                        const ownMessagesKey = `ownMessages_${chatId}`;
                        storage.set(coreUserAddress, ownMessagesKey, ownMessagesCache[chatId]);
                        console.log(`❌ Updated message ${messageId} status to 'failed' in cache for chat ${chatId}`);
                        break;
                    }
                }
            }
        }
        
        function addMessageToDisplay(message) {
            const messagesContainer = document.getElementById('messages');
            
            const isSentByUser = message.sender === coreUserAddress;
            const statusIcon = message.deliveryStatus === 'sending' ? '&#128336;' : '&#9989;';
            
            const messageHTML = `
                <div class="message ${isSentByUser ? 'sent' : ''}" Data-message-id="${message.id}">
                    <div class="message-content ${isSentByUser ? 'sent' : 'received'}">
                        <div class="message-sender">
                            ${message.sender.slice(0, 8)}...
                        </div>
                        <div>${message.content}</div>
                        <div class="message-meta">
                            <span>${new Date(message.timestamp * 1000).toLocaleTimeString()}</span>
                            ${isSentByUser ? `<span class="message-status">${statusIcon}</span>` : ''}
                        </div>
                    </div>
                </div>
            `;
            
            messagesContainer.insertAdjacentHTML('beforeend', messageHTML);
            messagesContainer.scrollTop = messagesContainer.scrollHeight;
        }
        
        // New chat creation
        document.getElementById('newChatBtn').addEventListener('click', async () => {
            console.log('New Chat button clicked!');
            showCreateChatModal();
        });

        function checkForExistingChat(recipientAddress) {
            if (!allChatsCache || !allUserProcesses.owned) {
                return null;
            }

            for (const processId of allUserProcesses.owned) {
                for (const chatId in allChatsCache) {
                    const chat = allChatsCache[chatId];

                    if (chat.sourceProcessId !== processId) {
                        continue;
                    }

                    const members = chat.members || [];
                    const memberAddresses = members.map(m => m.address);
                    const hasCurrentUser = memberAddresses.includes(coreUserAddress);
                    const hasRecipient = memberAddresses.includes(recipientAddress);

                    if (hasCurrentUser && hasRecipient && members.length === 2) {
                        return {
                            chatId: chatId,
                            nickname: chat.nickname || 'Existing Chat',
                            members: memberAddresses,
                            ownedByUser: true
                        };
                    }
                }
            }

            return null;
        }

        document.getElementById('createChatForm').addEventListener('submit', async (e) => {
            e.preventDefault();

            const modal = document.getElementById('createChatModal');
            const nickname = document.getElementById('chatNickname').value.trim() || 'New Chat';
            const submitButton = modal.querySelector('button[type="submit"]');
            const originalButtonText = submitButton.textContent;

            const memberAddresses = [];
            for (let i = 0; i < memberFieldCount; i++) {
                const input = document.getElementById(`memberAddress${i}`);
                if (input) {
                    const address = input.value.trim();
                    if (address) {
                        memberAddresses.push(address);
                    }
                }
            }

            if (memberAddresses.length === 0) {
                showToast('Please add at least one member', 'warning');
                return;
            }

            if (memberAddresses.includes(coreUserAddress)) {
                showToast('Cannot add yourself as a member', 'error');
                return;
            }

            const uniqueAddresses = [...new Set(memberAddresses)];
            if (uniqueAddresses.length !== memberAddresses.length) {
                showToast('Duplicate addresses found. Each member must be unique.', 'warning');
                return;
            }

            try {
                submitButton.disabled = true;
                submitButton.textContent = 'Creating Chat...';
                submitButton.style.cursor = 'not-allowed';
                submitButton.style.opacity = '0.6';

                await createNewChat(memberAddresses, nickname);
                closeCreateChatModal();

            } catch (error) {
                console.error('Failed to create chat:', error);
                showToast('Failed to create chat. Please try again.', 'error');
            } finally {
                submitButton.disabled = false;
                submitButton.textContent = originalButtonText;
                submitButton.style.cursor = 'pointer';
                submitButton.style.opacity = '1';
            }
        });

        document.querySelectorAll('#createChatModal input').forEach(input => {
            input.addEventListener('focus', () => {
                input.style.borderColor = 'var(--primary)';
                input.style.background = 'var(--bg-primary)';
            });
            input.addEventListener('blur', () => {
                input.style.borderColor = 'var(--border-medium)';
                input.style.background = 'var(--bg-secondary)';
            });
        });

        const contactPickerBtn = document.getElementById('contactPickerBtn');
        if (contactPickerBtn) {
            contactPickerBtn.addEventListener('click', () => {
                openContactPickerModal();
            });
        }

        const closeContactsModalBtn = document.getElementById('closeContactsModal');
        if (closeContactsModalBtn) {
            closeContactsModalBtn.addEventListener('click', closeContactsModal);
        }

        const addContactBtn = document.getElementById('addContactBtn');
        if (addContactBtn) {
            addContactBtn.addEventListener('click', openAddContactModal);
        }

        const addContactForm = document.getElementById('addContactForm');
        if (addContactForm) {
            addContactForm.addEventListener('submit', async (e) => {
                e.preventDefault();

                const submitButton = e.target.querySelector('button[type="submit"]');
                const originalButtonText = submitButton.textContent;

                try {
                    submitButton.textContent = 'Adding...';
                    submitButton.disabled = true;

                    const contactData = {
                        name: document.getElementById('contactName').value.trim(),
                        address: document.getElementById('contactAddress').value.trim(),
                        email: document.getElementById('contactEmail').value.trim(),
                        phone: document.getElementById('contactPhone').value.trim(),
                        twitter: document.getElementById('contactTwitter').value.trim(),
                        linkedin: document.getElementById('contactLinkedIn').value.trim(),
                        company: document.getElementById('contactCompany').value.trim(),
                        website: document.getElementById('contactWebsite').value.trim(),
                        notes: document.getElementById('contactNotes').value.trim(),
                        tags: document.getElementById('contactTags').value.trim()
                    };

                    await addContact(contactData);

                    closeAddContactModal();
                    renderContactsList('contactsList'); // Refresh the contacts list

                    showToast('Contact added successfully!', 'success');
                } catch (error) {
                    console.error('❌ Failed to add contact:', error);
                    showToast('Failed to add contact: ' + error.message, 'error');
                } finally {
                    submitButton.textContent = originalButtonText;
                    submitButton.disabled = false;
                }
            });
        }

        const contactsSearch = document.getElementById('contactsSearch');
        if (contactsSearch) {
            contactsSearch.addEventListener('input', (e) => {
                renderContactsList('contactsList', e.target.value);
            });
        }

        const contactSelectorSearch = document.getElementById('contactSelectorSearch');
        if (contactSelectorSearch) {
            contactSelectorSearch.addEventListener('input', (e) => {
                renderContactPickerList(e.target.value);
            });
        }

        document.getElementById('contactsModal').addEventListener('click', (e) => {
            if (e.target === e.currentTarget) closeContactsModal();
        });

        document.getElementById('addContactModal').addEventListener('click', (e) => {
            if (e.target === e.currentTarget) closeAddContactModal();
        });

        document.getElementById('contactSelectorModal').addEventListener('click', (e) => {
            if (e.target === e.currentTarget) closeContactPickerModal();
        });

        
        let memberFieldCount = 0;

        function showCreateChatModal() {
            console.log('Showing new chat modal...');
            const modal = document.getElementById('createChatModal');
            modal.classList.add('open');

            const container = document.getElementById('memberFieldsContainer');
            container.innerHTML = '';
            memberFieldCount = 0;

            addMemberField();

            setTimeout(() => {
                document.getElementById('chatNickname').focus();
            }, 100);
        }

        function addMemberField() {
            const container = document.getElementById('memberFieldsContainer');
            const fieldId = memberFieldCount++;

            const fieldDiv = document.createElement('div');
            fieldDiv.className = 'recipient-input-group';
            fieldDiv.setAttribute('Data-member-field', fieldId);

            const template = document.getElementById('memberInputFieldTemplate');
            const content = template.content.cloneNode(true);

            const input = content.querySelector('.member-address-input');
            input.id = `memberAddress${fieldId}`;

            const pickerBtn = content.querySelector('.contact-picker-btn');
            pickerBtn.addEventListener('click', () => openContactPickerForMember(fieldId));

            const removeBtn = content.querySelector('.remove-field-btn');
            if (fieldId > 0) {
                removeBtn.addEventListener('click', () => removeMemberField(fieldId));
            } else {
                removeBtn.remove();
            }

            fieldDiv.appendChild(content);
            container.appendChild(fieldDiv);
        }

        window.removeMemberField = function(fieldId) {
            const field = document.querySelector(`[Data-member-field="${fieldId}"]`);
            if (field) {
                field.remove();
            }
        };

        window.openContactPickerForMember = function(fieldId) {
            window.currentMemberFieldId = fieldId;
            openContactPickerModal();
        };

        document.addEventListener('DOMContentLoaded', () => {
            const addBtn = document.getElementById('addMemberFieldBtn');
            if (addBtn) {
                addBtn.addEventListener('click', addMemberField);
            }

            const chatsList = document.getElementById('chatsList');
            if (chatsList) {
                chatsList.addEventListener('click', (event) => {
                    const retryBtn = event.target.closest('.chat-item-retry-btn');
                    if (retryBtn) {
                        const processId = retryBtn.getAttribute('data-process-id');
                        if (processId) {
                            retrySingleProcess(processId);
                        }
                        return;
                    }

                    const chatItem = event.target.closest('.chat-item:not(.loading):not(.error)');
                    if (chatItem) {
                        const chatId = chatItem.getAttribute('data-chat-id');
                        if (chatId) {
                            selectChat(chatId);
                        }
                    }
                });

                chatsList.addEventListener('mouseenter', (event) => {
                    const chatItem = event.target.closest('.chat-item:not(.loading):not(.error)');
                    if (chatItem) {
                        chatItem.style.background = 'var(--bg-primary)';
                        chatItem.style.borderLeftColor = 'var(--primary)';
                        chatItem.style.borderLeftWidth = '3px';
                    }
                }, true);

                chatsList.addEventListener('mouseleave', (event) => {
                    const chatItem = event.target.closest('.chat-item:not(.loading):not(.error)');
                    if (chatItem) {
                        chatItem.style.background = 'transparent';
                        chatItem.style.borderLeftColor = 'transparent';
                        chatItem.style.borderLeftWidth = '0px';
                    }
                }, true);
            }

            const contactPicker = document.getElementById('contactSelectorList');
            if (contactPicker) {
                contactPicker.addEventListener('click', (event) => {
                    const contactItem = event.target.closest('.contact-item');
                    if (contactItem) {
                        const address = contactItem.getAttribute('data-address');
                        const name = contactItem.getAttribute('data-name');
                        if (address && name) {
                            selectContactForChat(address, name);
                        }
                    }
                });
            }

            const emojiGrid = document.getElementById('emojiGrid');
            if (emojiGrid) {
                emojiGrid.addEventListener('click', (event) => {
                    const emojiButton = event.target.closest('.emoji-item');
                    if (emojiButton) {
                        const emoji = emojiButton.getAttribute('data-emoji');
                        if (emoji) {
                            selectEmoji(emoji, currentChat, sendToChatHost);
                        }
                    }
                });
            }

            const messagesContainer = document.getElementById('messages');
            if (messagesContainer) {
                messagesContainer.addEventListener('click', (event) => {
                    const reactionChip = event.target.closest('.reaction-chip');
                    if (reactionChip) {
                        const messageId = reactionChip.getAttribute('data-message-id');
                        const emoji = reactionChip.getAttribute('data-emoji');
                        const hasMyReaction = reactionChip.getAttribute('data-has-my-reaction') === 'true';

                        if (messageId && emoji) {
                            if (hasMyReaction) {
                                openEmojiPicker(messageId, 'replace', emoji);
                            } else {
                                showReactionInfo(messageId, emoji);
                            }
                        }
                    }
                });
            }
        });
        
        window.closeCreateChatModal = function() {
            const modal = document.getElementById('createChatModal');
            if (modal) {
                modal.classList.remove('open');
            }
        };

        window.openContactsModal = openContactsModal;
        window.closeContactsModal = closeContactsModal;
        window.openAddContactModal = openAddContactModal;
        window.closeAddContactModal = closeAddContactModal;
        window.openContactPickerModal = openContactPickerModal;
        window.closeContactPickerModal = closeContactPickerModal;
        window.selectContactForChat = selectContactForChat;
        
        async function createNewChat(memberAddresses, chatNickname = 'New Chat') {
            try {
                if (!coreUserProcessId) {
                    throw new Error('No user process ID available');
                }

                const aesKey = await crypto.subtle.generateKey(
                    { name: 'AES-GCM', length: 256 },
                    true,
                    ['encrypt', 'decrypt']
                );

                const aesKeyRaw = await crypto.subtle.exportKey('raw', aesKey);
                const aesKeyArray = new Uint8Array(aesKeyRaw);

                const members = [];

                const userPublicKey = await coreHybridCrypto.getArweavePublicKey(coreUserAddress);
                const userEncryptedKeyBuffer = await crypto.subtle.encrypt(
                    { name: 'RSA-OAEP' },
                    userPublicKey,
                    aesKeyArray
                );
                const userEncryptedKey = coreHybridCrypto.arrayBufferToBase64(userEncryptedKeyBuffer);
                members.push({
                    address: coreUserAddress,
                    encryptedKey: userEncryptedKey,
                    joinedAt: Date.now()
                });

                for (const memberAddress of memberAddresses) {
                    const memberPublicKey = await coreHybridCrypto.getArweavePublicKey(memberAddress);
                    const memberEncryptedKeyBuffer = await crypto.subtle.encrypt(
                        { name: 'RSA-OAEP' },
                        memberPublicKey,
                        aesKeyArray
                    );
                    const memberEncryptedKey = coreHybridCrypto.arrayBufferToBase64(memberEncryptedKeyBuffer);
                    members.push({
                        address: memberAddress,
                        encryptedKey: memberEncryptedKey,
                        joinedAt: Date.now()
                    });
                }

                const messageId = await coreAo.message({
                    process: coreUserProcessId,
                    tags: [
                        { name: "Action", value: "create-chat" },
                        { name: "Nickname", value: chatNickname }
                    ],
                    signer: createSigner(coreWallet),
                    data: JSON.stringify({ members: members })
                });

                const { Messages, Spawns, Output, Error: aoError } = await coreAo.result({
                    message: messageId,
                    process: coreUserProcessId
                });
                
                if (Messages && Messages.length > 0) {
                    const responseMessage = Messages[0];

                    const dataTag = responseMessage.Tags?.find(tag => tag.name === 'Data');
                    const responseData = dataTag?.value || responseMessage.Data;

                    try {
                        const response = JSON.parse(responseData);
                        if (response.status === 'success') {
                            const chatId = response.chatId;
                            console.log(`✅ Chat created on server: ${chatId}, instantiating locally...`);

                            const aesKeyRaw = await crypto.subtle.exportKey('raw', aesKey);
                            const aesKeyBase64 = coreHybridCrypto.arrayBufferToBase64(aesKeyRaw);
                            storage.set(coreUserAddress, `aesKey:${chatId}`, aesKeyBase64);
                            console.log(`🔑 Cached AES key for new chat ${chatId}`);

                            const newChat = {
                                id: chatId,
                                nickname: chatNickname,
                                members: members,
                                total_messageCount: 0,
                                messageCounts: {},
                                stateHashes: {},
                                messages: {},
                                sourceProcessId: coreUserProcessId,
                                owner: coreUserAddress,
                                chat_type: members.length <= 2 ? 'direct' : 'group',
                                created: Date.now(),
                                isNewlyCreated: true  // Flag to defer dryrun
                            };

                            allChatsCache[chatId] = newChat;

                            chatServerTotals.set(chatId, 0);
                            storage.set(coreUserAddress, `serverTotal:${chatId}`, 0);

                            setChatRoute(chatId, coreUserProcessId);

                            addChatToSidebar(newChat);

                            selectChat(chatId);

                            showToast('Chat created! You can start messaging immediately.', 'success');
                        } else {
                            showToast('Failed to create chat: ' + (response.message || 'Unknown error'), 'error');
                        }
                    } catch (parseError) {
                        console.error('Failed to parse response:', parseError);
                        console.log('Raw response Data:', responseData);
                        showToast('Chat creation request sent! Check your chat list.', 'success');
                    }
                } else if (aoError) {
                    console.error('AO Error:', aoError);
                    showToast('Failed to create chat: ' + aoError, 'error');
                } else {
                    console.log('No response message received');
                    showToast('Chat creation request sent! Check your chat list.', 'success');
                }
            } catch (error) {
                console.error('Failed to create chat:', error);
                showToast('Failed to create chat: ' + error.message, 'error');
            }
        }

        document.getElementById('chatOptionsBtn')?.addEventListener('click', function(e) {
            e.stopPropagation();
            const menu = document.getElementById('chatOptionsMenu');
            if (menu.style.display === 'none' || !menu.style.display) {
                const btnRect = this.getBoundingClientRect();
                menu.style.position = 'absolute';
                menu.style.top = (btnRect.bottom + 5) + 'px';
                menu.style.right = '20px';
                menu.style.display = 'block';
            } else {
                menu.style.display = 'none';
            }
        });

        document.addEventListener('click', function(e) {
            const menu = document.getElementById('chatOptionsMenu');
            const btn = document.getElementById('chatOptionsBtn');
            if (menu && !menu.contains(e.target) && e.target !== btn) {
                menu.style.display = 'none';
            }
        });

        window.openAddMemberModal = function() {
            document.getElementById('chatOptionsMenu').style.display = 'none';

            if (!currentChat) {
                showToast('No chat selected', 'error');
                return;
            }

            const chat = allChatsCache[currentChat];
            if (!chat || !chat.members) {
                console.error('Invalid chat for add member:', { currentChat, chat, allChatsCache: Object.keys(allChatsCache) });
                showToast('Invalid chat - please select a chat first', 'error');
                return;
            }

            const modal = document.getElementById('addMemberModal');
            if (modal) modal.classList.add('open');
        };

        window.closeAddMemberModal = function() {
            const modal = document.getElementById('addMemberModal');
            if (modal) modal.classList.remove('open');
            document.getElementById('newMemberAddress').value = '';
        };

        window.openContactPickerForAddMember = function() {
            window.addMemberMode = true;
            openContactPickerModal();
        };

        const originalSelectContactForChat = window.selectContactForChat;
        window.selectContactForChat = function(contactId) {
            if (window.addMemberMode) {
                const contact = contacts.find(c => c.id === contactId);
                if (contact) {
                    document.getElementById('newMemberAddress').value = contact.address;
                }
                closeContactPickerModal();
                window.addMemberMode = false;
            } else {
                originalSelectContactForChat(contactId);
            }
        };

        document.getElementById('addMemberForm')?.addEventListener('submit', async function(e) {
            e.preventDefault();

            const newMemberAddress = document.getElementById('newMemberAddress').value.trim();

            if (!newMemberAddress) {
                showToast('Please enter a member address', 'warning');
                return;
            }

            if (!currentChat) {
                showToast('No chat selected', 'error');
                return;
            }

            const chat = allChatsCache[currentChat];
            if (!chat || !chat.members) {
                showToast('Invalid chat', 'error');
                return;
            }

            if (chat.members.some(m => m.address === newMemberAddress)) {
                showToast('This address is already a member', 'warning');
                return;
            }

            try {
                const userMember = chat.members.find(m => m.address === coreUserAddress);
                if (!userMember || !userMember.encryptedKey) {
                    throw new Error('Could not find user in chat members');
                }

                const encryptedKeyBuffer = coreHybridCrypto.base64ToArrayBuffer(userMember.encryptedKey);
                const aesKeyArray = await coreWallet.decrypt(encryptedKeyBuffer, { name: 'RSA-OAEP', hash: { name: 'SHA-256' } });

                const newMemberPublicKey = await coreHybridCrypto.getArweavePublicKey(newMemberAddress);
                const newMemberEncryptedKeyBuffer = await crypto.subtle.encrypt(
                    { name: 'RSA-OAEP' },
                    newMemberPublicKey,
                    aesKeyArray
                );
                const newMemberEncryptedKey = coreHybridCrypto.arrayBufferToBase64(newMemberEncryptedKeyBuffer);

                const messageId = await coreAo.message({
                    process: coreUserProcessId,
                    tags: [
                        { name: "Action", value: "add-member" },
                        { name: "Chat-Id", value: currentChat },
                        { name: "Member-Address", value: newMemberAddress },
                        { name: "Encrypted-Key", value: newMemberEncryptedKey }
                    ],
                    signer: createSigner(coreWallet),
                    data: ""
                });

                showToast('Member added successfully!', 'success');
                closeAddMemberModal();

                await loadUserChats();
            } catch (error) {
                console.error('Failed to add member:', error);
                showToast('Failed to add member: ' + error.message, 'error');
            }
        });

        window.openRemoveMemberModal = function() {
            document.getElementById('chatOptionsMenu').style.display = 'none';

            const chat = allChatsCache[currentChat];
            if (!chat || !chat.members) {
                showToast('Invalid chat', 'error');
                return;
            }

            const membersList = document.getElementById('membersList');
            membersList.innerHTML = '';

            const removableMembers = chat.members.filter((m, index) => index !== 0); // Exclude owner (first member)

            if (removableMembers.length === 0) {
                const template = document.getElementById('noMembersTemplate');
                membersList.appendChild(template.content.cloneNode(true));
            } else {
                removableMembers.forEach(member => {
                    const memberDiv = document.createElement('div');
                    memberDiv.className = 'member-item';

                    const template = document.getElementById('memberListItemTemplate');
                    const content = template.content.cloneNode(true);

                    content.querySelector('.member-address').textContent =
                        member.address.substring(0, 20) + '...';

                    const removeBtn = content.querySelector('.remove-member-btn');
                    removeBtn.addEventListener('click', () => removeMember(member.address));

                    memberDiv.appendChild(content);
                    membersList.appendChild(memberDiv);
                });
            }

            const modal = document.getElementById('removeMemberModal');
            if (modal) modal.classList.add('open');
        };

        window.closeRemoveMemberModal = function() {
            const modal = document.getElementById('removeMemberModal');
            if (modal) modal.classList.remove('open');
        };

        window.removeMember = async function(memberAddress) {
            if (!currentChat) {
                showToast('No chat selected', 'error');
                return;
            }

            if (!confirm(`Remove ${memberAddress.substring(0, 20)}... from this chat?`)) {
                return;
            }

            try {
                const messageId = await coreAo.message({
                    process: coreUserProcessId,
                    tags: [
                        { name: "Action", value: "remove-member" },
                        { name: "Chat-Id", value: currentChat },
                        { name: "Member-Address", value: memberAddress }
                    ],
                    signer: createSigner(coreWallet),
                    data: ""
                });

                showToast('Member removed successfully!', 'success');
                closeRemoveMemberModal();

                await loadUserChats();
            } catch (error) {
                console.error('Failed to remove member:', error);
                showToast('Failed to remove member: ' + error.message, 'error');
            }
        };

        let sendInProgress = false;
        let lastSendTime = 0;
        const SEND_DEBOUNCE_MS = 300;
        
        const debouncedSendMessage = async () => {
            const now = Date.now();
            if (sendInProgress || (now - lastSendTime) < SEND_DEBOUNCE_MS) {
                console.log('🚫 Send blocked - too fast or already in progress');
                return;
            }
            
            lastSendTime = now;
            sendInProgress = true;
            
            const sendBtn = document.getElementById('sendBtn');
            const messageInput = document.getElementById('messageInput');
            sendBtn.disabled = true;
            sendBtn.textContent = 'Sending...';
            messageInput.disabled = true;
            
            try {
                await sendMessage();
            } finally {
                sendInProgress = false;
                sendBtn.disabled = false;
                sendBtn.textContent = 'Send';
                messageInput.disabled = false;
            }
        };
        
        document.getElementById('sendBtn').addEventListener('click', debouncedSendMessage);
        document.getElementById('messageInput').addEventListener('keypress', (e) => {
            if (e.key === 'Enter') debouncedSendMessage();
        });

        // Note: displayMessagesCache, ownMessagesCache, allChatsCache, chatRoute, currentChatHost
        // are now declared at the top of the file

        function loadChatRoute() {
            if (!coreUserAddress) return;
            chatRoute = storage.get(coreUserAddress, 'chatRoute', {});
            console.log('📍 Loaded chatRoute:', Object.keys(chatRoute).length, 'routes');
        }

        function saveChatRoute() {
            if (!coreUserAddress) return;
            storage.set(coreUserAddress, 'chatRoute', chatRoute);
        }

        function setChatRoute(chatId, hostProcessId) {
            chatRoute[chatId] = hostProcessId;
            saveChatRoute();
            console.log('📍 Set route:', chatId, '→', hostProcessId);
        }

        function getChatRoute(chatId) {
            return chatRoute[chatId] || null;
        }

        function invalidateChatRoute(chatId) {
            delete chatRoute[chatId];
            saveChatRoute();
            console.log('❌ Invalidated route for:', chatId);
        }

        
        function updateAllChatUnreadCounts() {
            try {
                Object.keys(allChatsCache).forEach(chatId => {
                    if (chatId.startsWith('_contacts') || chatId === '_contactsData' || chatId === '_contactsStateHash' ||
                        chatId === '_BUILD_VERSION' || chatId === '_MASTER_VERSION' ||
                        chatId === '_USER_PROCESS_VERSION' || chatId === '_FRONTEND_VERSION') {
                        return; // Skip metadata fields
                    }

                    const chat = allChatsCache[chatId];
                    if (!chat) return;

                    const serverTotal = chatServerTotals.get(chatId) || chat.total_messageCount || 0;

                    chat.lastMessage = serverTotal > 0 ?
                        `${serverTotal} message${serverTotal !== 1 ? 's' : ''}` :
                        'No messages yet';

                    const chatElement = document.querySelector(`[Data-chat-id="${chatId}"]`);
                    if (chatElement) {
                        const previewElement = chatElement.querySelector('.chat-item-preview');
                        if (previewElement) {
                            previewElement.textContent = chat.lastMessage;
                            console.log(`💬 Updated message count for chat ${chatId}: "${chat.lastMessage}"`);
                        }
                    }

                    if (chatId === currentChat) {
                        chatUnreadCounts[chatId] = 0;
                        updateChatListUnreadUI(chatId, 0);
                        return;
                    }

                    let lastSeen = storage.get(coreUserAddress, `lastSeen:${chatId}`, 0);
                    const lastUserMsgCount = storage.get(coreUserAddress, `lastUserMsgCount:${chatId}`, 0);
                    const currentUserMsgCount = (chat.messageCounts && chat.messageCounts[coreUserAddress]) || 0;

                    if (currentUserMsgCount > lastUserMsgCount) {
                        const userNewMessages = currentUserMsgCount - lastUserMsgCount;
                        lastSeen = lastSeen + userNewMessages;
                        storage.set(coreUserAddress, `lastSeen:${chatId}`, lastSeen);
                        storage.set(coreUserAddress, `lastUserMsgCount:${chatId}`, currentUserMsgCount);
                        console.log(`Adjusted lastSeen for chat ${chatId} by +${userNewMessages} (user's own messages)`);
                    }
                    const unreadCount = Math.max(0, serverTotal - lastSeen);
                    chatUnreadCounts[chatId] = unreadCount;

                    if (unreadCount > 0) {
                        console.log(`🔔 Badge for chat ${chatId}: ${unreadCount} (serverTotal: ${serverTotal}, lastSeen: ${lastSeen})`);
                    }

                    updateChatListUnreadUI(chatId, unreadCount);
                });
            } catch (error) {
                console.error('Failed to update unread counts:', error);
            }
        }

        function markChatAsRead(chatId) {
            try {
                const chat = allChatsCache[chatId];
                if (!chat) return;

                const serverTotal = chatServerTotals.get(chatId) || chat.total_messageCount || 0;
                storage.set(coreUserAddress, `lastSeen:${chatId}`, serverTotal);

                const userMessageCount = (chat.messageCounts && chat.messageCounts[coreUserAddress]) || 0;
                storage.set(coreUserAddress, `lastUserMsgCount:${chatId}`, userMessageCount);

                chatUnreadCounts[chatId] = 0;

                updateChatListUnreadUI(chatId, 0);

                console.log(`Marked chat ${chatId} as read (serverTotal: ${serverTotal}, userMsgCount: ${userMessageCount})`);
            } catch (error) {
                console.error('Failed to mark chat as read:', error);
            }
        }
        
        function detectAndAddNewChats() {
            try {
                const currentChatElements = document.querySelectorAll('[Data-chat-id]');
                const displayedChatIds = new Set();
                currentChatElements.forEach(element => {
                    const chatId = element.getAttribute('Data-chat-id');
                    if (chatId) displayedChatIds.add(chatId);
                });
                
                const newChatsFound = [];
                Object.keys(allChatsCache).forEach(chatId => {
                    if (chatId.startsWith('_contacts') || chatId === '_contactsData' || chatId === '_contactsStateHash') {
                        return; // Skip contacts fields
                    }

                    const chat = allChatsCache[chatId];

                    let isUserMember = false;
                    if (chat.members && Array.isArray(chat.members)) {
                        isUserMember = chat.members.some(member => member.address === coreUserAddress);
                    }
                    
                    if (isUserMember && !displayedChatIds.has(chatId)) {
                        newChatsFound.push(chatId);
                    }
                });
                
                if (newChatsFound.length > 0) {
                    console.log(`Found ${newChatsFound.length} new chats:`, newChatsFound);
                    loadUserChats(); // Rebuild the entire chat list
                }
                
                return newChatsFound.length > 0;
            } catch (error) {
                console.error('Failed to detect new chats:', error);
                return false;
            }
        }
        
        let badgeUpdatesPending = new Map(); // chatId -> unreadCount
        let badgeUpdateScheduled = false;

        function flushBadgeUpdates() {
            badgeUpdateScheduled = false;
            const updates = new Map(badgeUpdatesPending);
            badgeUpdatesPending.clear();

            updates.forEach((unreadCount, chatId) => {
                const chatElement = document.querySelector(`[Data-chat-id="${chatId}"]`);
                if (chatElement) {
                    let badge = chatElement.querySelector('.unread-badge');

                    if (unreadCount > 0) {
                        if (!badge) {
                            badge = document.createElement('span');
                            badge.className = 'unread-badge';
                            chatElement.appendChild(badge);
                        }
                        badge.textContent = unreadCount > 99 ? '99+' : unreadCount.toString();
                        badge.classList.remove('hidden');
                        console.log(`✅ Updated badge DOM for chat ${chatId}: ${badge.textContent}`);
                    } else if (badge) {
                        badge.classList.add('hidden');
                        console.log(`🔕 Cleared badge DOM for chat ${chatId}`);
                    }
                }
            });
        }

        // Function to update chat list UI with unread count (throttled)
        function updateChatListUnreadUI(chatId, unreadCount) {
            // Queue this update
            badgeUpdatesPending.set(chatId, unreadCount);

            // Schedule flush if not already scheduled
            if (!badgeUpdateScheduled) {
                badgeUpdateScheduled = true;
                requestAnimationFrame(flushBadgeUpdates);
            }
        }
        
        // Message tracking for status updates
        let messageStates = {};
        const pendingMessages = new Set();
        
        
        function getCachedChatState(chatId) {
            try {
                const chat = allChatsCache[chatId];
                if (chat) {
                    return {
                        stateHash: chat.stateHash || null,
                        messageCount: chat.messageCount || 0,
                        lastUpdated: chat.lastUpdated || 0,
                        exists: true,
                        messages: chat.messages || []
                    };
                }
                return { stateHash: null, messageCount: 0, lastUpdated: 0, exists: false, messages: [] };
            } catch (error) {
                console.error('Failed to get cached chat state:', error);
                return { stateHash: null, messageCount: 0, lastUpdated: 0, exists: false, messages: [] };
            }
        }
        

        async function sendMessage() {
            const input = document.getElementById('messageInput');
            const message = input.value.trim();
            
            if (message && currentChat) {
                setChatSending(currentChat, true);

                updateAutoRefreshStatus();
                const encoder = new TextEncoder();
                const Data = encoder.encode(message + currentChat + coreUserAddress);
                const hashBuffer = await crypto.subtle.digest('SHA-256', Data);
                const hashArray = Array.from(new Uint8Array(hashBuffer));
                const contentHash = hashArray.map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
                const messageKey = `${currentChat}_${contentHash}`;
                
                if (pendingMessages.has(messageKey)) {
                    console.log('🚫 Duplicate message detected (same content), ignoring send request');
                    return;
                }
                
                pendingMessages.add(messageKey);
                
                const messageId = `msg_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

                const originChatId = currentChat;

                const newMessage = {
                    id: messageId,
                    content: message,
                    sender: coreUserAddress,
                    timestamp: Math.floor(Date.now() / 1000),
                    deliveryStatus: 'sending',
                    decrypted: 'no',
                    originChatId: originChatId // Track which chat this message belongs to
                };
                
                input.value = '';
                
                if (!ownMessagesCache[currentChat]) {
                    const ownMessagesKey = `ownMessages_${currentChat}`;
                    const storedMessages = storage.get(coreUserAddress, ownMessagesKey);
                    if (storedMessages && storedMessages.length > 0) {
                        ownMessagesCache[currentChat] = storedMessages.map(msg => ({
                            ...msg,
                            deliveryStatus: 'sent'
                        }));
                        console.log(`📦 Loaded ${storedMessages.length} existing messages from localStorage before send`);
                    } else {
                        ownMessagesCache[currentChat] = [];
                        console.log('📝 Starting fresh message cache for chat');
                    }
                }
                
                const existingMessage = ownMessagesCache[currentChat].find(msg => msg.id === messageId);
                if (existingMessage) {
                    console.warn('🚨 DUPLICATE MESSAGE ID in own cache:', messageId);
                    console.warn('Existing:', existingMessage);
                    console.warn('New:', newMessage);
                    return; // Don't add duplicate
                }
                
                ownMessagesCache[currentChat].push(newMessage);
                
                addMessageToDisplay(newMessage);
                
                try {
                    const recipientAddress = await getRecipientAddress(currentChat);
                    if (!recipientAddress) {
                        showToast('Cannot determine recipient address', 'error');
                        updateMessageStatus(messageId, 'failed');
                        pendingMessages.delete(messageKey);
                        return;
                    }
                    
                    console.log('🔑 Ensuring recipient public key before encryption...');
                    try {
                        await ensureRecipientPublicKey(recipientAddress);
                        console.log('✅ Recipient public key confirmed, proceeding with encryption');
                    } catch (keyError) {
                        console.error('❌ Failed to get recipient public key:', keyError);
                        
                        if (keyError.message.includes('needs to send their first message')) {
                            showToast(keyError.message, 'error');
                        } else if (keyError.message.includes('declined to request')) {
                            showToast('Cannot send encrypted message without recipient verification.', 'warning');
                        } else {
                            showToast('Cannot establish secure connection with recipient: ' + keyError.message, 'error');
                        }
                        
                        updateMessageStatus(messageId, 'failed');
                        pendingMessages.delete(messageKey);
                        return;
                    }

                    const chat = allChatsCache[currentChat];
                    if (chat) {
                        const canSend = await coreHybridCrypto.requireChatAesKeyOrBlock(chat, coreUserAddress, currentSession, showToast);
                        if (!canSend) {
                            console.error('❌ Preflight check failed: Cannot resolve chat key');
                            updateMessageStatus(messageId, 'failed');
                            pendingMessages.delete(messageKey);
                            return;
                        }
                    }

                    let currentMessages = ownMessagesCache[currentChat] || [];

                    const messageIds = currentMessages.map(m => m.id);
                    const uniqueIds = new Set(messageIds);
                    if (messageIds.length !== uniqueIds.size) {
                        console.error('🚨 DUPLICATE MESSAGE IDs detected in encryption array!');
                        console.error('All IDs:', messageIds);
                        console.error('Unique IDs:', Array.from(uniqueIds));
                        const seenIds = new Set();
                        currentMessages = currentMessages.filter(msg => {
                            if (seenIds.has(msg.id)) {
                                console.warn('Removing duplicate message:', msg.id);
                                return false;
                            }
                            seenIds.add(msg.id);
                            return true;
                        });
                        console.log(`Removed ${messageIds.length - currentMessages.length} duplicate messages`);
                    }

                    const chatAesKey = await coreHybridCrypto.resolveChatAesKey(
                        currentChat,
                        chat,
                        coreUserAddress,
                        currentSession,
                        storage,
                        showWalletApprovalOverlay,
                        hideWalletApprovalOverlay,
                        walletType
                    );
                    console.log('🔑 Resolved chat AES key for encryption (unified cache)');

                    const encryptedChatPackage = await coreHybridCrypto.encryptChatMessages(
                        currentMessages,
                        coreUserAddress,
                        recipientAddress,
                        chatAesKey,
                        null  // No longer using wrapped keys, just the unwrapped CryptoKey
                    );
                    
                    await sendChatUpdateToBackend(
                        messageId,
                        currentChat, 
                        encryptedChatPackage,
                        recipientAddress
                    );
                    
                    updateMessageStatus(messageId, 'sent');

                    if (ownMessagesCache[originChatId]) {
                        const messageIndex = ownMessagesCache[originChatId].findIndex(msg => msg.id === messageId);
                        if (messageIndex !== -1) {
                            ownMessagesCache[originChatId][messageIndex].deliveryStatus = 'sent';
                            console.log(`✅ Updated message ${messageId} status to 'sent' in cache for chat ${originChatId}`);
                        }
                    }

                    const ownMessagesKey = `ownMessages_${originChatId}`;
                    const ownStateHashKey = `ownStateHash_${originChatId}`;
                    storage.set(coreUserAddress, ownMessagesKey, ownMessagesCache[originChatId] || []);
                    storage.set(coreUserAddress, ownStateHashKey, encryptedChatPackage.stateHash);

                    const currentTotal = chatServerTotals.get(originChatId) || 0;
                    const newTotal = currentTotal + 1;
                    chatServerTotals.set(originChatId, newTotal);
                    storage.set(coreUserAddress, `serverTotal:${originChatId}`, newTotal);

                    if (allChatsCache[originChatId]) {
                        allChatsCache[originChatId].total_messageCount = newTotal;
                        if (!allChatsCache[originChatId].messageCounts) {
                            allChatsCache[originChatId].messageCounts = {};
                        }
                        const userMsgCount = (allChatsCache[originChatId].messageCounts[coreUserAddress] || 0) + 1;
                        allChatsCache[originChatId].messageCounts[coreUserAddress] = userMsgCount;
                    }

                    storage.set(coreUserAddress, `lastSeen:${originChatId}`, newTotal);
                    storage.set(coreUserAddress, `lastUserMsgCount:${originChatId}`,
                        allChatsCache[originChatId]?.messageCounts?.[coreUserAddress] || 1);

                    console.log(`📊 Updated local counts after send: total=${newTotal}`);

                    const originChat = allChatsCache[originChatId];
                    if (originChat && originChat.isNewlyCreated) {
                        console.log(`🎯 First message sent in new chat ${originChatId}, enabling refresh...`);
                        originChat.isNewlyCreated = false;

                        startAutoRefresh();

                        refreshChat(originChatId).catch(err => {
                            console.warn(`⚠️ First refresh failed for ${originChatId}:`, err);
                        });
                    }

                    pendingMessages.delete(messageKey);
                    
                } catch (error) {
                    console.error('Failed to send message:', error);
                    
                    showToast('Failed to send message: ' + error.message, 'error');
                    updateMessageStatus(messageId, 'failed');
                    
                    pendingMessages.delete(messageKey);
                } finally {
                    setChatSending(currentChat, false);

                    resetAutoRefreshCountdown();
                }
            }
        }
        
        async function requestPublicKeyViaSignature(recipientAddress) {
            try {
                if (recipientAddress === coreUserAddress && window.arweaveWallet) {
                    console.log('🔑 Attempting to get own public key via coreWallet API (no signature)...');

                    try {
                        const publicKeyData = await window.arweaveWallet.getActivePublicKey();

                        if (publicKeyData) {
                            console.log('✅ Got public key from coreWallet API without signature');

                            const publicKey = await coreHybridCrypto.importArweavePublicKey(publicKeyData);
                            coreHybridCrypto.publicKeys[recipientAddress] = publicKey;
                            await savePublicKeyToCache(recipientAddress, publicKey);

                            console.log('✅ Public key cached successfully');
                            return publicKey;
                        }
                    } catch (apiError) {
                        console.warn('⚠️ getActivePublicKey failed, falling back to signature method:', apiError.message);
                    }
                }

                const userConfirmed = await showPublicKeyRequestModal(recipientAddress);
                if (!userConfirmed) {
                    throw new Error('User declined to request public key signature');
                }

                if (recipientAddress === coreUserAddress) {
                    const message = `HyperGram public key extraction for ${recipientAddress}`;

                    showWalletApprovalOverlay('Please sign message to enable encryption...');

                    try {
                        const signatureData = await window.arweaveWallet.signMessage(new TextEncoder().encode(message));
                        hideWalletApprovalOverlay();

                        const publicKey = await extractPublicKeyFromSignatureData(signatureData, recipientAddress);

                        coreHybridCrypto.publicKeys[recipientAddress] = publicKey;
                        await savePublicKeyToCache(recipientAddress, publicKey);

                        showWalletApprovalOverlay('Encryption enabled successfully!', '#4caf50');
                        setTimeout(() => hideWalletApprovalOverlay(), 2000);

                        return publicKey;

                    } catch (signError) {
                        hideWalletApprovalOverlay();
                        throw new Error(`Signature failed: ${signError.message}`);
                    }
                } else {
                    throw new Error(`This coreWallet (${recipientAddress.slice(0,8)}...) needs to send their first message to enable encrypted messaging. Please ask them to send you a message first.`);
                }

            } catch (error) {
                console.error('Failed to request public key via signature:', error);
                throw error;
            }
        }
        
        async function extractPublicKeyFromSignatureData(signatureData, address) {
            try {
                console.log('Extracting public key from signature Data for:', address);
                
                if (window.arweaveWallet && address === coreUserAddress) {
                    try {
                        const publicKey = await window.arweaveWallet.getActivePublicKey();
                        if (publicKey) {
                            return await coreHybridCrypto.importArweavePublicKey(publicKey);
                        }
                    } catch (e) {
                        console.log('Could not get public key directly from coreWallet');
                    }
                }
                
                throw new Error('Could not extract public key from signature Data');
                
            } catch (error) {
                console.error('Failed to extract public key from signature:', error);
                throw error;
            }
        }
        
        async function showPublicKeyRequestModal(recipientAddress) {
            return new Promise((resolve) => {
                const modal = document.getElementById('publicKeyRequestModal');

                const recipientText = document.getElementById('pkModalRecipient');
                recipientText.textContent = `To send encrypted messages to ${recipientAddress.slice(0,8)}...${recipientAddress.slice(-4)}, we need to verify their coreWallet.`;

                const setupText = document.getElementById('pkModalSetup');
                setupText.textContent = 'This is a one-time setup that enables secure messaging between you.';

                const statusText = document.getElementById('pkModalStatus');
                if (recipientAddress === coreUserAddress) {
                    statusText.textContent = "You'll be asked to sign a simple message to enable encryption.";
                    statusText.className = 'pk-status-self';
                } else {
                    statusText.textContent = 'The recipient needs to sign a message to enable encryption with their coreWallet.';
                    statusText.className = 'pk-status-other';
                }

                const proceedBtn = document.getElementById('pkProceedBtn');
                proceedBtn.textContent = recipientAddress === coreUserAddress ? 'Sign Message' : 'Ask Recipient';

                modal.addEventListener('click', (e) => {
                    const Action = e.target.getAttribute('Data-Action');
                    if (Action === 'proceed') {
                        modal.style.display = 'none';
                        resolve(true);
                    } else if (Action === 'cancel' || e.target === modal) {
                        modal.style.display = 'none';
                        resolve(false);
                    }
                });

                modal.style.display = 'flex';
            });
        }
        
        
        async function ensureRecipientPublicKey(recipientAddress) {
            try {
                console.log('🔑 Ensuring public key for:', recipientAddress);
                
                if (coreHybridCrypto.publicKeys[recipientAddress]) {
                    console.log('✅ Public key found in memory cache for:', recipientAddress);
                    return coreHybridCrypto.publicKeys[recipientAddress];
                }
                
                const cachedKey = await loadPublicKeyFromCache(recipientAddress);
                if (cachedKey) {
                    coreHybridCrypto.publicKeys[recipientAddress] = cachedKey;
                    console.log('✅ Public key loaded from persistent cache for:', recipientAddress);
                    return cachedKey;
                }
                
                console.log('🔍 Trying GraphQL extraction for:', recipientAddress);
                try {
                    await extractAndCachePublicKey(recipientAddress);
                    if (coreHybridCrypto.publicKeys[recipientAddress]) {
                        await savePublicKeyToCache(recipientAddress, coreHybridCrypto.publicKeys[recipientAddress]);
                        console.log('✅ Public key extracted via GraphQL and cached for:', recipientAddress);
                        return coreHybridCrypto.publicKeys[recipientAddress];
                    }
                } catch (graphqlError) {
                    console.log('⚠️ GraphQL failed for:', recipientAddress, graphqlError.message);
                }
                
                console.log('📝 Requesting signature for public key from:', recipientAddress);
                const publicKey = await requestPublicKeyViaSignature(recipientAddress);
                
                if (publicKey) {
                    console.log('✅ Public key obtained via signature for:', recipientAddress);
                    return publicKey;
                }
                
                throw new Error(`Could not obtain public key for ${recipientAddress} via any method`);
                
            } catch (error) {
                console.error('❌ Failed to ensure recipient public key:', error);
                throw new Error(`Unable to get public key for ${recipientAddress}: ${error.message}`);
            }
        }

        async function extractAndCachePublicKey(address) {
            if (coreHybridCrypto.publicKeys[address]) {
                console.log('Public key already cached for:', address);
                return;
            }
            
            console.log('Attempting to extract and cache public key for:', address);
            
            try {
                const query = `
                query {
                    transactions(owners: ["${address}"], first: 1) {
                        edges {
                            node {
                                id
                                owner {
                                    address
                                    key
                                }
                            }
                        }
                    }
                }`;
                
                const response = await fetch('https://arweave-search.goldsky.com/graphql', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ query })
                });
                
                const graphqlResponse = await response.json();
                const publicKeyData = graphqlResponse.data.transactions.edges[0]?.node.owner.key;
                
                if (publicKeyData) {
                    const publicKey = await coreHybridCrypto.importArweavePublicKey(publicKeyData);
                    coreHybridCrypto.publicKeys[address] = publicKey;
                    console.log('✅ Public key extracted and cached for:', address);
                } else {
                    console.log('⏳ Public key not yet available in GraphQL for:', address, '(indexing in progress)');
                }
                
            } catch (error) {
                console.warn('Failed to extract public key for:', address, error);
            }
        }

        async function sendToChatHost(chatId, tags, Data = '') {
            console.log('🚀 sendToChatHost called for chat:', chatId);

            let hostProcessId = getChatRoute(chatId);

            if (!hostProcessId) {
                console.warn('⚠️ No cached route for chat:', chatId, '- attempting discovery...');
                hostProcessId = await discoverChatHost(chatId);

                if (!hostProcessId) {
                    throw new Error('Cannot find host process for chat. Please refresh the chat list.');
                }
            }

            console.log('📍 Routing to host process:', hostProcessId);

            const enhancedTags = [
                ...tags,
                { name: 'Route-Process-Id', value: hostProcessId }
            ];

            try {
                const messageId = await coreAo.message({
                    process: hostProcessId,
                    tags: enhancedTags,
                    signer: createSigner(coreWallet),
                    data: Data
                });

                console.log('✅ Message sent to host, ID:', messageId);

                const messageResult = await coreAo.result({
                    message: messageId,
                    process: hostProcessId
                });

                if (messageResult.Error) {
                    const errorData = tryParseJSON(messageResult.Error);
                    if (errorData?.code === 'chat_not_found') {
                        console.warn('⚠️ Chat not found on this host - invalidating route and retrying...');
                        invalidateChatRoute(chatId);

                        const newHostProcessId = await discoverChatHost(chatId);
                        if (newHostProcessId && newHostProcessId !== hostProcessId) {
                            console.log('🔄 Retrying with discovered host:', newHostProcessId);
                            return await sendToChatHost(chatId, tags, Data); // Recursive retry
                        } else {
                            throw new Error('Chat host process not found after discovery');
                        }
                    }
                }

                return messageResult;

            } catch (error) {
                console.error('❌ Failed to send to chat host:', error);
                throw error;
            }
        }

        async function discoverChatHost(chatId) {
            console.log('🔍 Discovering host for chat:', chatId);

            const allProcessIds = [...allUserProcesses.owned, ...allUserProcesses.recipient];

            for (const processId of allProcessIds) {
                try {
                    const messageId = await coreAo.message({
                        process: processId,
                        tags: [{ name: 'Action', value: 'Info' }],
                        signer: createSigner(coreWallet),
                        data: ''
                    });
                    const result = await coreAo.result({
                        message: messageId,
                        process: processId
                    });

                    if (result?.Messages?.[0]) {
                        const dataTag = result.Messages[0].Tags?.find(tag => tag.name === 'Data');
                        const chatsData = dataTag?.value || result.Messages[0].Data;

                        if (chatsData) {
                            const processChats = JSON.parse(chatsData);

                            if (processChats[chatId]) {
                                console.log('✅ Found chat on process:', processId);
                                setChatRoute(chatId, processId);
                                return processId;
                            }
                        }
                    }
                } catch (error) {
                    console.warn('Failed to query process', processId, ':', error);
                }
            }

            console.error('❌ Could not discover host for chat:', chatId);
            return null;
        }

        // Helper to try parsing JSON
        function tryParseJSON(str) {
            try {
                return JSON.parse(str);
            } catch (e) {
                return null;
            }
        }

        async function sendChatUpdateToBackend(msgId, chatId, encryptedChatPackage, recipientAddress) {
            console.log('🚀 sendChatUpdateToBackend called');
            console.log('  - msgId:', msgId);
            console.log('  - chatId:', chatId);
            console.log('  - messageCount:', encryptedChatPackage.messageCount);

            try {
                // Prepare message Data (large encrypted payload goes in body)
                const messageData = {
                    encryptedMessages: encryptedChatPackage.encryptedMessages,
                    iv: encryptedChatPackage.iv,
                    aesKeyForSender: encryptedChatPackage.aesKeyForSender,
                    aesKeyForRecipient: encryptedChatPackage.aesKeyForRecipient,
                    senderAddress: encryptedChatPackage.senderAddress,
                    recipientAddress: encryptedChatPackage.recipientAddress
                };

                // Prepare tags
                const tags = [
                    { name: "Action", value: "update-chat-messages" },
                    { name: "Chat-Id", value: chatId },
                    { name: "Encrypted", value: "true" },
                    { name: "State-Hash", value: encryptedChatPackage.stateHash || "" },
                    { name: "Message-Count", value: (encryptedChatPackage.messageCount || 0).toString() },
                    { name: "Last-Message-Id", value: msgId },
                    { name: "Last-Updated", value: encryptedChatPackage.lastUpdated.toString() }
                ];

                const result = await sendToChatHost(chatId, tags, JSON.stringify(messageData));

                console.log('✅ Message sent successfully');

                await extractAndCachePublicKey(coreUserAddress);

                if (result.Messages && result.Messages.length > 0) {
                    console.log('Chat update sent successfully');
                    return { success: true, messages: result.Messages };
                } else if (result.Error) {
                    console.error('AO Error:', result.Error);
                    throw new Error(`Failed to send chat update: ${result.Error}`);
                } else {
                    console.log('Chat update sent, no explicit response');
                    return { success: true, messages: [] };
                }

            } catch (error) {
                console.error('❌ Failed to send message:', error);
                throw error;
            }
        }


        document.getElementById('closeEmojiPicker')?.addEventListener('click', () => {
            document.getElementById('emojiPickerModal').classList.remove('open');
        });

        document.getElementById('emojiPickerModal')?.addEventListener('click', (e) => {
            if (e.target.id === 'emojiPickerModal') {
                document.getElementById('emojiPickerModal').classList.remove('open');
            }
        });

        // ===== WINDOW EXPORTS FOR ONCLICK HANDLERS =====
        // Export functions to window for HTML onclick handlers

        window.openEmojiPicker = openEmojiPicker;
        window.selectEmoji = (emoji) => selectEmoji(emoji, currentChat, sendToChatHost);
        window.toggleReaction = (emoji, messageId) => toggleReaction(emoji, messageId, currentChat, sendToChatHost);
        window.showReactionInfo = (messageId, emoji) => showReactionInfo(messageId, emoji, currentChat);

        window.openContactsModal = openContactsModal;
        window.closeContactsModal = closeContactsModal;
        window.openAddContactModal = openAddContactModal;
        window.closeAddContactModal = closeAddContactModal;
        window.selectContactForChat = selectContactForChat;
        // Expose loadUserChats globally so wallet-login can call it without importing
        window.loadUserChats = loadUserChats;

        // Expose Emoji utilities globally so UI modules can use them
        window.EmojiUtils = EmojiUtils;
        window.EmojiPalette = EmojiPalette;

        window.disconnectWallet = disconnectWallet;
        window.connectWallet = () => showWalletSelectionModal();

        // ===== INITIALIZATION =====
        // Set up event listeners when the module loads

        document.getElementById('connectWallet')?.addEventListener('click', () => {
            console.log('🔌 Connect coreWallet button clicked');
            showWalletSelectionModal();
        });

        console.log('✅ Messaging module loaded and initialized');

// ===== EXPORTS =====
export {
    loadUserChats
};

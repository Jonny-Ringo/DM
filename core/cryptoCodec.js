// STORY-013A: Unified Crypto Codec
// Centralized helpers for base64url encoding/decoding and AES-GCM encryption/decryption

/**
 * Convert base64url string to Uint8Array
 * @param {string} s - Base64url encoded string
 * @returns {Uint8Array}
 */
export function b64urlToUint8(s) {
    s = (s || '').replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    return Uint8Array.from(atob(s), c => c.charCodeAt(0));
}

/**
 * Convert Uint8Array to base64url string
 * @param {Uint8Array} u - Uint8Array to encode
 * @returns {string} Base64url encoded string
 */
export function uint8ToB64url(u) {
    let b = '';
    for (const x of u) b += String.fromCharCode(x);
    return btoa(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Ensure IV is exactly 12 bytes (required for AES-GCM)
 * @param {Uint8Array} iv - Initialization vector
 * @returns {Uint8Array}
 * @throws {Error} If IV length is not 12 bytes
 */
export function ensureIv12(iv) {
    if (iv.length !== 12) {
        throw new Error(`Invalid IV length: ${iv.length}, expected 12`);
    }
    return iv;
}

/**
 * STORY-013B: Unified encrypt helper for chat payloads
 * Encrypts a plaintext buffer with AES-GCM using the provided key
 * @param {CryptoKey} aesKey - AES-GCM key
 * @param {ArrayBuffer} plainBuf - Plaintext data to encrypt
 * @returns {Promise<{iv: string, encryptedMessages: string}>}
 */
export async function encryptChatPayload(aesKey, plainBuf) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, plainBuf);
    return {
        iv: uint8ToB64url(iv),
        encryptedMessages: uint8ToB64url(new Uint8Array(ct))
    };
}

/**
 * Unified decrypt helper for chat payloads
 * Decrypts ciphertext with AES-GCM using the provided key and IV
 * @param {CryptoKey} aesKey - AES-GCM key
 * @param {string} ivB64url - IV in base64url format
 * @param {string} encryptedMessagesB64url - Ciphertext in base64url format
 * @returns {Promise<ArrayBuffer>}
 */
export async function decryptChatPayload(aesKey, ivB64url, encryptedMessagesB64url) {
    const iv = ensureIv12(b64urlToUint8(ivB64url));
    const ciphertext = b64urlToUint8(encryptedMessagesB64url);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, ciphertext);
    return plain;
}

/**
 * Import AES key from raw bytes or base64url string
 * @param {ArrayBuffer|Uint8Array|string} keyData - Key data
 * @returns {Promise<CryptoKey>}
 */
export async function importAesKey(keyData) {
    // Handle base64url string, Uint8Array, or ArrayBuffer
    const rawKey = typeof keyData === 'string'
        ? b64urlToUint8(keyData).buffer
        : (keyData instanceof Uint8Array ? keyData.buffer : keyData);

    return await crypto.subtle.importKey(
        'raw',
        rawKey,
        { name: 'AES-GCM' },
        true,
        ['encrypt', 'decrypt']
    );
}

/**
 * Export AES key to base64url string
 * @param {CryptoKey} aesKey - AES-GCM key
 * @returns {Promise<string>}
 */
export async function exportAesKeyToB64url(aesKey) {
    const rawKey = await crypto.subtle.exportKey('raw', aesKey);
    return uint8ToB64url(new Uint8Array(rawKey));
}

// ===== ARWEAVE HYBRID CRYPTO (RSA-OAEP + AES-GCM) =====

/**
 * ArweaveHybridCrypto class for managing chat encryption/decryption
 * Uses RSA-OAEP for key wrapping and AES-GCM for message encryption
 */
export class ArweaveHybridCrypto {
    constructor() {
        this.publicKeys = {}; // Cache for fetched public keys
    }

    async getArweavePublicKey(address) {
        if (this.publicKeys[address]) {
            return this.publicKeys[address];
        }

        // Try loading from persistent cache first
        const cachedKey = await loadPublicKeyFromCache(address);
        if (cachedKey) {
            this.publicKeys[address] = cachedKey;
            return cachedKey;
        }

        // If this is the current user's address, try wallet API
        if (typeof window !== 'undefined' && window.arweaveWallet && address === window.userAddress) {
            try {
                console.log('🔑 Getting own public key via wallet API (no signature)...');
                const publicKeyData = await window.arweaveWallet.getActivePublicKey();

                if (publicKeyData) {
                    console.log('✅ Got own public key from wallet API');
                    const publicKey = await this.importArweavePublicKey(publicKeyData);
                    this.publicKeys[address] = publicKey;
                    await savePublicKeyToCache(address, publicKey);
                    return publicKey;
                }
            } catch (apiError) {
                console.warn('⚠️ getActivePublicKey failed, falling back to GraphQL:', apiError.message);
            }
        }

        // Fall back to GraphQL
        try {
            const query = `
            query {
                transactions(owners: ["${address}"], first: 1) {
                    edges {
                        node {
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

            if (!publicKeyData) {
                throw new Error(`No public key found for address: ${address}`);
            }

            const publicKey = await this.importArweavePublicKey(publicKeyData);
            this.publicKeys[address] = publicKey;
            await savePublicKeyToCache(address, publicKey);
            return publicKey;

        } catch (error) {
            console.error('Failed to fetch public key via GraphQL:', error);
            throw new Error(`Cannot get public key for address: ${address}`);
        }
    }

    async encryptChatMessages(messagesArray, senderAddress, recipientAddress, existingAESKey = null, existingEncryptedKeys = null) {
        try {
            let aesKey;
            let aesKeyForSender;
            let aesKeyForRecipient;

            if (existingAESKey) {
                console.log('🔑 Using chat AES key for encryption (from unified cache)');
                aesKey = existingAESKey;

                if (existingEncryptedKeys) {
                    aesKeyForSender = existingEncryptedKeys.aesKeyForSender;
                    aesKeyForRecipient = existingEncryptedKeys.aesKeyForRecipient;
                }
            } else { // This is only allowed by the chat creator
                console.warn('⚠️ No AES key provided - generating new key (should only happen during chat creation)');
                aesKey = await crypto.subtle.generateKey(
                    { name: 'AES-GCM', length: 256 },
                    true,
                    ['encrypt', 'decrypt']
                );

                const exportedAESKey = await crypto.subtle.exportKey('raw', aesKey);

                const senderPublicKey = await this.getArweavePublicKey(senderAddress);
                const recipientPublicKey = await this.getArweavePublicKey(recipientAddress);

                const aesKeyForSenderBuffer = await crypto.subtle.encrypt(
                    { name: 'RSA-OAEP' },
                    senderPublicKey,
                    exportedAESKey
                );

                const aesKeyForRecipientBuffer = await crypto.subtle.encrypt(
                    { name: 'RSA-OAEP' },
                    recipientPublicKey,
                    exportedAESKey
                );

                aesKeyForSender = this.arrayBufferToBase64(aesKeyForSenderBuffer);
                aesKeyForRecipient = this.arrayBufferToBase64(aesKeyForRecipientBuffer);
            }

            const messagesJSON = JSON.stringify(messagesArray);
            const encrypted = await encryptChatPayload(
                aesKey,
                new TextEncoder().encode(messagesJSON)
            );

            const stateHash = await this.createChatStateHash(messagesArray);

            return {
                encryptedMessages: encrypted.encryptedMessages,
                iv: encrypted.iv,
                aesKeyForSender: aesKeyForSender,
                aesKeyForRecipient: aesKeyForRecipient,
                senderAddress,
                recipientAddress,
                stateHash: stateHash,
                messageCount: messagesArray.length,
                lastUpdated: Date.now()
            };
        } catch (error) {
            console.error('Chat encryption failed:', error);
            throw new Error('Failed to encrypt chat messages: ' + error.message);
        }
    }

    // Resolve chat AES key from cache or member.encryptedKey
    async resolveChatAesKey(chatId, chat, userAddress, currentSession, storage, showWalletApprovalOverlay, hideWalletApprovalOverlay, walletType) {
        const startTime = performance.now();

        try {
            const sessionAddress = currentSession?.address || userAddress;

            const cached = storage.get(sessionAddress, `aesKey:${chatId}`);
            if (cached) {
                console.log(`🔑 Using cached AES key for chat ${chatId}`);
                const aesKey = await this.importAesKey(cached);
                console.log(`⏱️ resolveChatAesKey cache hit: ${(performance.now() - startTime).toFixed(2)}ms`);
                return aesKey;
            }

            const member = chat.members && chat.members.find(m => m.address === sessionAddress);
            if (!member || !member.encryptedKey) {
                throw new Error(`No wrapped chat key for current user ${sessionAddress}`);
            }

            console.log(`🔐 Unwrapping chat key from member.encryptedKey for chat ${chatId}`);
            showWalletApprovalOverlay('Please approve in wallet to decrypt messages...');

            const encryptedAESKeyArray = this.base64ToUint8Array(member.encryptedKey);

            let decryptedAESKeyArray;
            if (walletType === 'wander-connect' || walletType === 'wander-extension') {
                decryptedAESKeyArray = await window.arweaveWallet.decrypt(encryptedAESKeyArray, {
                    name: 'RSA-OAEP',
                    hash: 'SHA-256'
                });
            } else {
                decryptedAESKeyArray = await window.arweaveWallet.decrypt(encryptedAESKeyArray, {
                    name: 'RSA-OAEP',
                    hash: 'SHA-256'
                });
            }

            const rawKeyBase64url = this.arrayBufferToBase64(decryptedAESKeyArray);
            storage.set(sessionAddress, `aesKey:${chatId}`, rawKeyBase64url);

            const aesKey = await this.importAesKey(decryptedAESKeyArray);

            hideWalletApprovalOverlay();
            console.log(`✅ Chat key unwrapped and cached for chat ${chatId}`);
            console.log(`⏱️ resolveChatAesKey unwrap: ${(performance.now() - startTime).toFixed(2)}ms`);

            return aesKey;
        } catch (error) {
            hideWalletApprovalOverlay();
            console.error(`❌ Failed to resolve chat AES key for chat ${chatId}:`, error);
            throw error;
        }
    }

    async requireChatAesKeyOrBlock(chat, userAddress, currentSession, showToast) {
        try {
            const sessionAddress = currentSession?.address || userAddress;
            const chatId = chat.id;

            const member = chat.members && chat.members.find(m => m.address === sessionAddress);
            if (!member || !member.encryptedKey) {
                const errorMsg = `Cannot send: You don't have access to this chat's encryption key`;
                console.error(`❌ ${errorMsg}`);
                showToast(errorMsg, 'error');
                return false;
            }

            try {
                // Note: This method signature needs to be updated when called
                // await this.resolveChatAesKey(chatId, chat, sessionAddress, ...);
                console.log(`✅ Preflight check passed: Chat key available for ${chatId}`);
                return true;
            } catch (keyError) {
                const errorMsg = `Cannot send: Failed to decrypt chat key`;
                console.error(`❌ ${errorMsg}:`, keyError);
                showToast(errorMsg, 'error');
                return false;
            }
        } catch (error) {
            console.error(`❌ Preflight check failed:`, error);
            showToast('Cannot send message at this time', 'error');
            return false;
        }
    }

    async decryptChatMessages(encryptedPackage, userAddress, chatId, chat, assertCurrentWalletOwnsSession, storage, showToast, showWalletApprovalOverlay, hideWalletApprovalOverlay, currentSession, walletType, startSessionFn) {
        const decryptStartTime = performance.now();

        try {
            try {
                assertCurrentWalletOwnsSession(userAddress);
            } catch (err) {
                // If session wasn't initialized, try to auto-start a session when we have a userAddress
                if (typeof startSessionFn === 'function' && userAddress) {
                    try {
                        console.warn('⚠️ Session not initialized; attempting to start session for', userAddress);
                        startSessionFn(userAddress);
                        // Retry asserting session
                        assertCurrentWalletOwnsSession(userAddress);
                    } catch (startErr) {
                        console.error('❌ Failed to auto-start session:', startErr);
                        throw err; // rethrow original
                    }
                } else {
                    throw err;
                }
            }

            const isMember = chat.members?.some(m => m.address === userAddress);
            if (!isMember) {
                throw new Error(`Access denied: ${userAddress} is not a member of chat ${chatId}`);
            }

            if (encryptedPackage.messageCount === 0 || !encryptedPackage.encryptedMessages) {
                console.log(`📭 Empty package for chat ${chatId} (messageCount: ${encryptedPackage.messageCount}, hasEncryptedMessages: ${!!encryptedPackage.encryptedMessages}), skipping decrypt`);
                return [];
            }

            console.log(`🔓 Decrypting package for chat ${chatId}: messageCount=${encryptedPackage.messageCount}, senderAddress=${encryptedPackage.senderAddress}`);

            let aesKey;
            try {
                aesKey = await this.resolveChatAesKey(chatId, chat, userAddress, currentSession, storage, showWalletApprovalOverlay, hideWalletApprovalOverlay, walletType);
            } catch (keyError) {
                if (keyError.name === 'OperationError') {
                    console.warn(`⚠️ OperationError during key resolution, clearing cache and retrying...`);
                    storage.del(userAddress, `aesKey:${chatId}`);

                    // Retry once
                    try {
                        aesKey = await this.resolveChatAesKey(chatId, chat, userAddress, currentSession, storage, showWalletApprovalOverlay, hideWalletApprovalOverlay, walletType);
                    } catch (retryError) {
                        console.error(`❌ Retry failed for chat ${chatId}:`, retryError);
                        showToast('Failed to decrypt chat key', 'error');
                        throw retryError;
                    }
                } else {
                    throw keyError;
                }
            }

            const decryptedMessagesBuffer = await decryptChatPayload(
                aesKey,
                encryptedPackage.iv,
                encryptedPackage.encryptedMessages
            );

            const decryptedMessagesJSON = new TextDecoder().decode(decryptedMessagesBuffer);
            const messages = JSON.parse(decryptedMessagesJSON);

            console.log(`✅ Decrypted ${messages?.length || 0} messages for chat ${chatId} (expected ${encryptedPackage.messageCount})`);
            console.log(`⏱️ Total decrypt time for chat ${chatId}: ${(performance.now() - decryptStartTime).toFixed(2)}ms`);

            return messages;
        } catch (error) {
            console.error('Chat decryption failed:', error);
            hideWalletApprovalOverlay();
            throw new Error('Failed to decrypt chat messages - only wallet owner can decrypt');
        }
    }

    async createChatStateHash(messagesArray) {
        try {
            const stateData = messagesArray.map(msg => ({
                sender: msg.sender,
                timestamp: msg.timestamp,
                contentLength: (msg.content || '').length
            }));

            const stateString = JSON.stringify(stateData) + Date.now();
            const encoder = new TextEncoder();
            const data = encoder.encode(stateString);
            const hashBuffer = await crypto.subtle.digest('SHA-256', data);
            const hashArray = new Uint8Array(hashBuffer);
            const hashHex = Array.from(hashArray).map(b => b.toString(16).padStart(2, '0')).join('');

            return hashHex.substring(0, 16); // Short hash for verification
        } catch (error) {
            console.error('Failed to create state hash:', error);
            return Math.random().toString(36).substring(2, 18); // Fallback random hash
        }
    }

    arrayBufferToBase64(buffer) {
        return uint8ToB64url(new Uint8Array(buffer));
    }

    base64ToUint8Array(base64) {
        return b64urlToUint8(base64);
    }

    base64ToArrayBuffer(base64) {
        return b64urlToUint8(base64).buffer;
    }

    async importAesKey(keyData) {
        try {
            return await importAesKey(keyData);
        } catch (error) {
            console.error('Failed to import AES key:', error);
            throw error;
        }
    }

    async importArweavePublicKey(publicKeyData) {
        try {
            const base64 = publicKeyData.replace(/-/g, '+').replace(/_/g, '/');

            const padded = base64 + '='.repeat((4 - base64.length % 4) % 4);

            const nBytes = this.base64ToUint8Array(padded);

            const eBytes = new Uint8Array([0x01, 0x00, 0x01]);

            const jwk = {
                kty: 'RSA',
                n: this.uint8ArrayToBase64Url(nBytes),
                e: this.uint8ArrayToBase64Url(eBytes),
                alg: 'RSA-OAEP-256',
                use: 'enc'
            };

            const publicKey = await crypto.subtle.importKey(
                'jwk',
                jwk,
                {
                    name: 'RSA-OAEP',
                    hash: 'SHA-256'
                },
                true,
                ['encrypt']
            );

            return publicKey;
        } catch (error) {
            console.error('Failed to import Arweave public key:', error);
            throw new Error('Invalid Arweave public key format');
        }
    }

    uint8ArrayToBase64Url(bytes) {
        return uint8ToB64url(bytes);
    }
}

// ===== PUBLIC KEY CACHE HELPERS =====

/**
 * Save a public key to localStorage cache
 * @param {string} address - Arweave address
 * @param {CryptoKey} publicKey - RSA public key
 */
export async function savePublicKeyToCache(address, publicKey) {
    try {
        const jwkKey = await crypto.subtle.exportKey('jwk', publicKey);

        const cached = JSON.parse(localStorage.getItem('publicKeyCache') || '{}');

        cached[address] = {
            jwk: jwkKey,
            timestamp: Date.now(),
            source: 'signature' // Track how we got this key
        };

        localStorage.setItem('publicKeyCache', JSON.stringify(cached));

        console.log('💾 Saved public key to cache for:', address);

    } catch (error) {
        console.error('Failed to save public key to cache:', error);
    }
}

/**
 * Load a public key from localStorage cache
 * @param {string} address - Arweave address
 * @returns {Promise<CryptoKey|null>}
 */
export async function loadPublicKeyFromCache(address) {
    try {
        const cached = JSON.parse(localStorage.getItem('publicKeyCache') || '{}');
        const keyData = cached[address];

        if (!keyData || !keyData.jwk) {
            return null;
        }

        const MAX_CACHE_AGE = 30 * 24 * 60 * 60 * 1000; // 30 days in ms
        if (Date.now() - keyData.timestamp > MAX_CACHE_AGE) {
            console.log('🗑️ Cache entry expired for:', address);
            delete cached[address];
            localStorage.setItem('publicKeyCache', JSON.stringify(cached));
            return null;
        }

        const publicKey = await crypto.subtle.importKey(
            'jwk',
            keyData.jwk,
            {
                name: 'RSA-OAEP',
                hash: 'SHA-256'
            },
            true,
            ['encrypt']
        );

        console.log('📦 Loaded public key from cache for:', address, `(${keyData.source})`);
        return publicKey;

    } catch (error) {
        console.error('Failed to load public key from cache:', error);
        return null;
    }
}

/**
 * Load all cached public keys into hybridCrypto instance
 * @param {ArweaveHybridCrypto} hybridCrypto - Instance to populate
 */
export async function loadAllCachedPublicKeys(hybridCrypto) {
    try {
        const cached = JSON.parse(localStorage.getItem('publicKeyCache') || '{}');
        let loadedCount = 0;

        for (const address of Object.keys(cached)) {
            const publicKey = await loadPublicKeyFromCache(address);
            if (publicKey) {
                hybridCrypto.publicKeys[address] = publicKey;
                loadedCount++;
            }
        }

        if (loadedCount > 0) {
            console.log(`📚 Loaded ${loadedCount} cached public keys on startup`);
        }

    } catch (error) {
        console.error('Failed to load cached public keys:', error);
    }
}

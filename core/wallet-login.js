// STORY-027: Wallet & Login Module
// Handles wallet selection, connection, AO connect initialization, and master/child process login

import { WanderConnect } from "@wanderapp/connect";
import { connect, createSigner } from '@permaweb/aoconnect/browser';
import { startSession, cancelAllPollers, cancelAllTimers, storage } from './session.js';
import { showToast, showMainInterface, hideMainInterface, showWalletApprovalOverlay, hideWalletApprovalOverlay } from '../ui/core-ui.js';
import { ArweaveHybridCrypto, loadAllCachedPublicKeys } from '../core/cryptoCodec.js';

// ===== CONSTANTS =====

const MASTER_PROCESS_ID = '5tVRC410gAgrMzecsnYLw6pmAavaWTXDHN-GzGLCzK0';
const BUILD_VERSION = "A01-A01-A01"; // MASTER-USER_PROCESS-FRONTEND

// ===== WALLET STATE =====

let wallet = null;
let userAddress = null;
let walletType = null; // 'wander-extension' or 'wander-connect'
let wanderConnect = null; // Wander Connect instance
let ao = null;
let userProcessId = null;
let allUserProcesses = { owned: [], recipient: [] };
let isLoggingIn = false;

// Hybrid crypto instance (shared)
const hybridCrypto = new ArweaveHybridCrypto();

// ===== HELPER FUNCTIONS =====

function setStatus(elementId, text) {
    const element = document.getElementById(elementId);
    if (element) element.textContent = text;
}

async function setupCurrentWallet() {
    try {
        if (!userAddress || !wallet) {
            throw new Error('No wallet connected');
        }

        console.log('🔑 Setting up wallet for contacts encryption...');

        try {
            await hybridCrypto.getArweavePublicKey(userAddress);
            console.log('✅ User public key cached in hybridCrypto system');
        } catch (error) {
            console.log('⚠️ Could not cache public key in hybridCrypto system:', error.message);
        }

        window.currentWallet = {
            address: userAddress,
            wallet: wallet,
            type: walletType
        };

        console.log('✅ Wallet set up for contacts encryption');
        return true;

    } catch (error) {
        console.error('❌ Failed to setup wallet for contacts:', error);
        window.currentWallet = {
            address: userAddress,
            wallet: wallet,
            type: walletType
        };
        return false;
    }
}

function showWalletSelectionModal() {
    const modal = document.getElementById('walletSelectionModal');

    const hasWanderExtension = !!window.arweaveWallet;
    const hasWanderConnectSDK = !!WanderConnect;

    const connectOption = document.getElementById('wanderConnectOption');
    const connectStatus = document.getElementById('wanderConnectStatus');
    const extensionOption = document.getElementById('wanderExtensionOption');
    const extensionStatus = document.getElementById('wanderExtensionStatus');
    const extensionInstall = document.getElementById('wanderExtensionInstall');

    if (hasWanderConnectSDK) {
        connectOption.classList.remove('disabled');
        connectStatus.textContent = 'Available';
        connectStatus.className = 'wallet-status available';
    } else {
        connectOption.classList.add('disabled');
        connectStatus.textContent = 'SDK Loading...';
        connectStatus.className = 'wallet-status unavailable';
    }

    if (hasWanderExtension) {
        extensionOption.classList.remove('disabled');
        extensionStatus.style.display = 'inline';
        extensionInstall.style.display = 'none';
    } else {
        extensionOption.classList.add('disabled');
        extensionStatus.style.display = 'none';
        extensionInstall.style.display = 'inline';
    }

    modal.addEventListener('click', (e) => {
        if (e.target === modal) {
            closeWalletSelectionModal();
        }
    });

    const walletOptions = modal.querySelectorAll('.wallet-option:not(.disabled)');
    walletOptions.forEach(option => {
        option.addEventListener('click', async () => {
            const selectedWallet = option.getAttribute('data-wallet');
            closeWalletSelectionModal();
            // Avoid importing messaging here to prevent circular dependency.
            // If the caller (e.g. messaging module) wants to receive the post-login
            // callback, it can set `window.loadUserChats = loadUserChats` before
            // opening the wallet selector. connectWallet will call that if present.
            await connectWallet(selectedWallet);
        });
    });

    modal.style.display = 'flex';
}

function closeWalletSelectionModal() {
    const modal = document.getElementById('walletSelectionModal');
    if (modal) {
        modal.style.display = 'none';
    }
}

// ===== LOGIN TO MASTER PROCESS =====

async function loginToMasterProcess(loadUserChatsCallback) {
    // Allow callers to omit the callback; fall back to a global if present
    const _loadUserChatsCallback = loadUserChatsCallback || (typeof window.loadUserChats === 'function' ? window.loadUserChats : null);
    if (!ao || typeof ao.message !== 'function' || typeof ao.result !== 'function') {
        console.warn('⚠️ AO not initialized yet; cannot login.');
        return { status: 'ao_not_ready', message: 'AO Connect not initialized' };
    }

    if (isLoggingIn) {
        console.log('⏳ Login already in progress, skipping...');
        return { status: 'login_in_progress', message: 'Login already in progress' };
    }

    try {
        isLoggingIn = true;
        console.log('🔐 Logging into HyperGram master process...');
        console.log('📦 HyperGram Build Version:', BUILD_VERSION);
        setStatus('walletStatus', 'Connecting to HyperGram...');

        const loginMessageId = await ao.message({
            process: MASTER_PROCESS_ID,
            tags: [
                { name: 'Action', value: 'Login' }
            ]
        });

        console.log('📤 Login message sent:', loginMessageId);

        console.log('🔄 Setting up fetch interceptor...');
        const originalFetch = window.fetch;
        let rawComputeData = null;

        window.fetch = async (...args) => {
            const response = await originalFetch(...args);
            const url = args[0];

            if (typeof url === 'string' && url.includes('/compute=')) {
                console.log('🌐 Intercepted compute request:', url);
                const cloned = response.clone();
                rawComputeData = await cloned.json();
                console.log('📦 Captured raw compute data:', rawComputeData);
            }

            return response;
        };

        console.log('🔄 Calling ao.result() with interceptor active...');
        const loginResult = await ao.result({
            message: loginMessageId,
            process: MASTER_PROCESS_ID
        });

        window.fetch = originalFetch;
        console.log('✅ Fetch restored');

        console.log('📦 SDK filtered result:', loginResult);
        console.log('📦 Raw captured data:', rawComputeData);

        console.log('🔍 [STEP 1] Searching for provision data in raw response...');
        const outboxItem = rawComputeData?.results?.outbox?.["1"] || rawComputeData?.results?.outbox?.[0];

        // EXISTING USER PATH
        if (outboxItem?.userProcessId) {
            console.log('✅ [EXISTING USER] Login response found!');
            console.log('   • Primary Process:', outboxItem.userProcessId);
            console.log('   • Owned Processes:', outboxItem.ownedProcesses);
            console.log('   • Recipient Processes:', outboxItem.recipientProcesses);

            userProcessId = outboxItem.userProcessId;
            // Mutate the object instead of reassigning to preserve module bindings
            allUserProcesses.owned = outboxItem.ownedProcesses || [];
            allUserProcesses.recipient = outboxItem.recipientProcesses || [];
            window.userProcessId = userProcessId;
            window.allUserProcesses = allUserProcesses;

            console.log('📡 [EXISTING USER] Loading chat data from all processes...');
            setStatus('walletStatus', 'Loading your chats...');

            if (_loadUserChatsCallback) {
                await _loadUserChatsCallback();
            }

            console.log('✅ [EXISTING USER] Login complete!');
            setStatus('walletStatus', 'Connected');
            return;
        }

        // NEW USER PATH - PROVISION
        if (outboxItem?.provision) {
            console.log('✅ [NEW USER] PROVISION DATA FOUND in raw response!');

            const { nonceHash, capToken } = outboxItem.provision;
            const target = outboxItem.target || outboxItem.Target;

            console.log('✅ [STEP 3] Extracted provision materials:');
            console.log('   • Target:', target);
            console.log('   • NonceHash:', String(nonceHash).slice(0, 16) + '...');
            console.log('   • CapToken:', capToken);
            setStatus('walletStatus', 'Spawning your secure process...');

            const CHILD_MODULE_ID = 'ISShJH1ij-hPPt9St5UFFr_8Ys3Kj5cyg7zrMGt7H9s';
            const SCHEDULER = 'IYvbqGHMWZwpnTQEgDDv7S4C7uXORRwuAb7qGjBGGE4';
            const AUTHORITY = '5tVRC410gAgrMzecsnYLw6pmAavaWTXDHN-GzGLCzK0, IYvbqGHMWZwpnTQEgDDv7S4C7uXORRwuAb7qGjBGGE4, fcoN_xJeisVsPXA-trzVAuIiqO3ydLQxM-L4XbrQKzY';

            console.log('📡 [STEP 4A] Spawning blank child process...');

            const SIGNER = createSigner(wallet);
            const spawnedId = await ao.spawn({
                module: CHILD_MODULE_ID,
                scheduler: SCHEDULER,
                signer: SIGNER,
                tags: [
                    { name: 'Authority', value: AUTHORITY },
                    { name: 'Owner', value: MASTER_PROCESS_ID },
                    { name: 'Cap-Token', value: capToken },
                    { name: 'Nonce-Hash', value: String(nonceHash) },
                    { name: 'Parent', value: MASTER_PROCESS_ID }
                ]
            });
            console.log('✅ [STEP 4A] Child process spawned successfully:', spawnedId);
            setStatus('walletStatus', 'Bootstrapping child process...');

            const luaBootstrap = `
            Owner = "${MASTER_PROCESS_ID}"
            -- Announce child is ready - Master will validate and index
            Send({
            Target = "${MASTER_PROCESS_ID}",
            Tags = { Action = "ProcessReady" },
            Data = "${nonceHash},${userAddress}"
            })
            `;

            console.log('📡 [STEP 4B] Sending simple Eval to announce child to Master...');

            const evalMessageId = await ao.message({
                process: spawnedId,
                tags: [
                    { name: 'Action', value: 'Eval' }
                ],
                data: luaBootstrap,
                signer: SIGNER
            });

            console.log('✅ [STEP 4B] Eval sent successfully, message ID:', evalMessageId);

            // Wait for indexing
            console.log('⏳ Waiting 2s for indexing...');
            await new Promise(resolve => setTimeout(resolve, 2000));

            setStatus('walletStatus', 'Waiting for registration...');

            // Poll master for child to appear
            console.log('📡 [STEP 4D] Polling Master for child to appear in UserProcessMap...');
            const maxWaitTime = 15000;
            const pollInterval = 2000;
            const startTime = Date.now();
            let childIndexed = false;
            let pollAttempt = 0;

            while (Date.now() - startTime < maxWaitTime) {
                pollAttempt++;
                try {
                    const pollMessageId = await ao.message({
                        process: MASTER_PROCESS_ID,
                        tags: [{ name: 'Action', value: 'GetUserProcessMap' }],
                        data: userAddress
                    });

                    const pollResult = await ao.result({
                        message: pollMessageId,
                        process: MASTER_PROCESS_ID
                    });

                    if (pollResult.Messages && pollResult.Messages.length > 0) {
                        const responseData = JSON.parse(pollResult.Messages[0].Data || '{}');

                        if (responseData.status === 'ready' && responseData.ownedProcesses?.includes(spawnedId)) {
                            console.log('✅ [STEP 4D] Child found in UserProcessMap!');
                            childIndexed = true;
                            break;
                        }
                    }
                } catch (e) {
                    console.error(`❌ [Poll ${pollAttempt}] Poll failed:`, e.message);
                }

                await new Promise(resolve => setTimeout(resolve, pollInterval));
            }

            if (!childIndexed) {
                console.warn('⚠️ Child not indexed in UserProcessMap within 15s, continuing anyway...');
            }

            console.log('✅ [STEP 4E] Setting process ID and completing login...');
            userProcessId = spawnedId;
            allUserProcesses.owned = [spawnedId];
            allUserProcesses.recipient = [];
            window.userProcessId = userProcessId;
            window.allUserProcesses = allUserProcesses;

            setStatus('walletStatus', 'Loading your chats...');

            if (_loadUserChatsCallback) {
                await _loadUserChatsCallback();
            }

            console.log('✅ [STEP 4E] Login complete!');
            setStatus('walletStatus', 'Connected');

            return {
                status: 'spawned',
                processId: userProcessId,
                message: 'Child process spawned and registered'
            };
        }

        // FALLBACK PATH
        console.log('⚠️ No provision data found - checking for existing user...');
        const loginMessages = loginResult?.Messages || [];

        if (loginMessages && loginMessages.length > 0) {
            const responseData = JSON.parse(loginMessages[0].Data);

            if (responseData.ok && responseData.result?.userProcessId) {
                userProcessId = responseData.result.userProcessId;
                allUserProcesses.owned = responseData.result.ownedProcesses || [userProcessId];
                allUserProcesses.recipient = responseData.result.recipientProcesses || [];
                window.userProcessId = userProcessId;
                window.allUserProcesses = allUserProcesses;

                setStatus('walletStatus', 'Loading your chats...');

                if (_loadUserChatsCallback) {
                    await _loadUserChatsCallback();
                }

                console.log('✅ Login successful (fallback path)');
                setStatus('walletStatus', 'Connected');
                return {
                    status: 'success',
                    processId: userProcessId
                };
            }
        }

        throw new Error('Login failed: No valid response from master process');

    } catch (error) {
        console.error('❌ Login failed:', error);
        setStatus('walletStatus', 'Login failed: ' + error.message);
        return { status: 'error', message: error.message };
    } finally {
        isLoggingIn = false;
    }
}

// ===== CONNECT WALLET =====

async function connectWallet(type, loadUserChatsCallback) {
    try {
        setStatus('walletStatus', 'Connecting...');
        walletType = type;

        if (type === 'wander-connect') {
            if (typeof WanderConnect !== 'function') {
                setStatus('walletStatus', 'Wander Connect SDK not available. Please ensure it\'s properly imported.');
                console.error('Wander Connect SDK not found. Import failed.');
                return;
            }

            try {
                const handleWalletLoaded = async (e) => {
                    try {
                        const { permissions = [] } = e.detail || {};

                        if (permissions.length === 0) {
                            await window.arweaveWallet.connect(['ACCESS_ADDRESS', 'SIGN_TRANSACTION', 'ENCRYPT', 'DECRYPT', 'ACCESS_PUBLIC_KEY', 'ACCESS_ALL_ADDRESSES']);
                        }

                        userAddress = await window.arweaveWallet.getActiveAddress();
                        wallet = window.arweaveWallet;
                        walletType = 'wander-connect';

                        window.removeEventListener('arweaveWalletLoaded', handleWalletLoaded);

                        if (userAddress) {
                            startSession(userAddress);

                            localStorage.setItem('selectedWalletType', walletType);
                            setStatus('walletStatus', `Preparing your space...`);
                            closeWalletSelectionModal();

                            await setupCurrentWallet();

                            const SIGNER = createSigner(wallet);
                            ao = connect({
                                MODE: 'mainnet',
                                signer: SIGNER,
                                URL: 'https://jonny-ringo.xyz',
                                SCHEDULER: 'IYvbqGHMWZwpnTQEgDDv7S4C7uXORRwuAb7qGjBGGE4'
                            });
                            console.log('✅ AO Connect initialized');

                            try {
                                await loginToMasterProcess(loadUserChatsCallback);
                                setStatus('walletStatus', `Connected as ${userAddress.slice(0, 6)}...${userAddress.slice(-4)}`);
                                showMainInterface(userAddress, walletType);

                                // Note: loadUserChatsCallback is called inside loginToMasterProcess, no need to call again

                            } catch (loginError) {
                                console.error('❌ Master process login failed:', loginError);
                                setStatus('walletStatus', 'Failed to connect to HyperGram: ' + loginError.message);
                                return;
                            }
                        }

                    } catch (error) {
                        console.error('Wander Connect wallet loading error:', error);
                        setStatus('walletStatus', 'Wander Connect authentication failed: ' + error.message);
                        window.removeEventListener('arweaveWalletLoaded', handleWalletLoaded);
                    }
                };

                window.addEventListener('arweaveWalletLoaded', handleWalletLoaded);

                if (!wanderConnect) {
                    wanderConnect = new WanderConnect({ clientId: "FREE_TRIAL" });
                }

                setStatus('walletStatus', 'Waiting for wallet connection...');

                if (window.arweaveWallet) {
                    handleWalletLoaded({ detail: {} });
                }

                return;

            } catch (connectError) {
                console.error('Wander Connect error:', connectError);
                setStatus('walletStatus', 'Wander Connect initialization failed: ' + connectError.message);
                return;
            }

        } else if (type === 'wander-extension') {
            if (!window.arweaveWallet) {
                setStatus('walletStatus', 'Wander Extension not available');
                return;
            }

            await window.arweaveWallet.connect(['ACCESS_ADDRESS', 'SIGN_TRANSACTION', 'ENCRYPT', 'DECRYPT', 'ACCESS_PUBLIC_KEY', 'ACCESS_ALL_ADDRESSES']);
            userAddress = await window.arweaveWallet.getActiveAddress();
            wallet = window.arweaveWallet;
        }

        if (userAddress) {
            startSession(userAddress);

            localStorage.setItem('selectedWalletType', type);

            setStatus('walletStatus', `Preparing your space...`);

            await setupCurrentWallet();

            const SIGNER = createSigner(wallet);
            ao = connect({
                MODE: 'mainnet',
                signer: SIGNER,
                URL: 'https://jonny-ringo.xyz',
                SCHEDULER: 'IYvbqGHMWZwpnTQEgDDv7S4C7uXORRwuAb7qGjBGGE4'
            });
            console.log('✅ AO Connect initialized');

            try {
                await loginToMasterProcess(loadUserChatsCallback);

                setStatus('walletStatus', `Connected as ${userAddress.slice(0, 6)}...${userAddress.slice(-4)}`);
                showMainInterface(userAddress, walletType);

                // Note: loadUserChatsCallback is called inside loginToMasterProcess, no need to call again

            } catch (loginError) {
                console.error('❌ Master process login failed:', loginError);
                setStatus('walletStatus', 'Failed to connect to HyperGram: ' + loginError.message);
                return;
            }
        } else {
            setStatus('walletStatus', 'Failed to get wallet address');
        }
    } catch (error) {
        console.error('Wallet connection failed:', error);
        setStatus('walletStatus', 'Connection failed: ' + error.message);
    }
}

// ===== DISCONNECT WALLET =====

function disconnectWallet() {
    console.log('🔌 Disconnecting wallet...');

    // Cancel all session-specific operations
    cancelAllPollers();
    cancelAllTimers();

    if (walletType === 'wander-connect' && wanderConnect) {
        try {
            wanderConnect.destroy();
            wanderConnect = null;
        } catch (error) {
            console.log('Error disconnecting Wander Connect:', error);
        }
    }

    localStorage.removeItem('selectedWalletType');

    wallet = null;
    userAddress = null;
    walletType = null;
    wanderConnect = null;

    // Clear UI
    const messagesContainer = document.getElementById('messages');
    if (messagesContainer) {
        messagesContainer.innerHTML = '';
    }

    const chatTitle = document.getElementById('chatTitle');
    if (chatTitle) {
        chatTitle.textContent = 'Select a chat to start messaging';
    }

    hideMainInterface();
    setStatus('walletStatus', '');
}

// ===== IMPORTANT: IMPORT PATTERN FOR MUTABLE VARIABLES =====
//
// The variables below are reassigned during connectWallet(). Due to how
// ES6 modules work, direct imports will see STALE values (initial null).
//
// CORRECT PATTERN (see messaging.js):
//   import { wallet as coreWallet, userAddress as coreUserAddress } from './wallet-login.js';
//
// INCORRECT PATTERN (causes bugs):
//   import { wallet, userAddress } from './wallet-login.js';
//   // These will ALWAYS be null even after login!
//
// Variables needing aliased imports:
//   - wallet, userAddress, walletType, wanderConnect
//   - ao, userProcessId, allUserProcesses
//
// Constants (no aliasing needed):
//   - MASTER_PROCESS_ID, BUILD_VERSION, hybridCrypto
//
// ===== EXPORTS =====

export {
    wallet,
    userAddress,
    walletType,
    wanderConnect,
    ao,
    userProcessId,
    allUserProcesses,
    MASTER_PROCESS_ID,
    BUILD_VERSION,
    hybridCrypto,
    connectWallet,
    disconnectWallet,
    loginToMasterProcess,
    showWalletSelectionModal,
    closeWalletSelectionModal,
    setupCurrentWallet,
    setStatus
};

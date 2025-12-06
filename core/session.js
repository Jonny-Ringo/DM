// STORY-027: Session & Storage Module
// Handles session isolation, tracked timers/pollers, and namespaced localStorage

// ===== SESSION STATE =====

let currentSession = {
    address: null,
    sessionId: null
};

let activePollers = new Set(); // Track active polling operations
let activeTimers = new Set(); // Track active timeouts/intervals

// ===== LOCALSTORAGE NAMESPACE HELPERS =====

const ns = (addr) => `hypergram:${addr}:`;
const getKey = (addr, key) => ns(addr) + key;

// ===== STORAGE WRAPPER (NAMESPACED BY ADDRESS) =====

const storage = {
    get(addr, key, fallback = null) {
        try {
            const v = localStorage.getItem(getKey(addr, key));
            return v ? JSON.parse(v) : fallback;
        } catch (e) {
            console.error(`Failed to get storage key ${key} for ${addr}:`, e);
            return fallback;
        }
    },
    set(addr, key, val) {
        try {
            localStorage.setItem(getKey(addr, key), JSON.stringify(val));
        } catch (e) {
            console.error(`Failed to set storage key ${key} for ${addr}:`, e);
        }
    },
    del(addr, key) {
        try {
            localStorage.removeItem(getKey(addr, key));
        } catch (e) {
            console.error(`Failed to delete storage key ${key} for ${addr}:`, e);
        }
    },
    clear(addr) {
        const prefix = ns(addr);
        const keys = Object.keys(localStorage);
        keys.forEach(key => {
            if (key.startsWith(prefix)) {
                localStorage.removeItem(key);
            }
        });
    }
};

// ===== SESSION MANAGEMENT =====

function generateSessionId() {
    return `session_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
}

function startSession(address, caches = {}) {
    console.log(`🔄 Starting new session for wallet: ${address}`);

    cancelAllPollers();
    cancelAllTimers();

    // Clear caches (passed in from main app to avoid circular dependency)
    if (caches.allChatsCache) caches.allChatsCache.value = {};
    if (caches.displayMessagesCache) caches.displayMessagesCache.value = {};
    if (caches.ownMessagesCache) caches.ownMessagesCache.value = {};
    if (caches.chatRoute) caches.chatRoute.value = {};
    if (caches.currentChatHost) caches.currentChatHost.value = null;
    if (caches.chatReactionStateHashes) caches.chatReactionStateHashes.clear();
    if (caches.reactionIndex) caches.reactionIndex.clear();
    if (caches.refreshController) caches.refreshController.clear();
    if (caches.chatServerTotals) caches.chatServerTotals.clear();

    // Mutate existing object to maintain object identity across modules
    currentSession.address = address;
    currentSession.sessionId = generateSessionId();

    console.log(`✅ Session started: ${currentSession.sessionId}`);
    return currentSession.sessionId;
}

function cancelAllPollers() {
    console.log(`🛑 Cancelling ${activePollers.size} active pollers`);
    activePollers.forEach(poller => {
        if (typeof poller.cancel === 'function') {
            poller.cancel();
        }
    });
    activePollers.clear();
}

function cancelAllTimers() {
    console.log(`🛑 Cancelling ${activeTimers.size} active timers`);
    activeTimers.forEach(timer => {
        if (timer.type === 'timeout') {
            clearTimeout(timer.id);
        } else if (timer.type === 'interval') {
            clearInterval(timer.id);
        }
    });
    activeTimers.clear();
}

function setTrackedTimeout(fn, delay, sessionId = currentSession.sessionId) {
    const timerId = setTimeout(() => {
        if (sessionId === currentSession.sessionId) {
            fn();
        }
        activeTimers.delete(timer);
    }, delay);

    const timer = { id: timerId, type: 'timeout' };
    activeTimers.add(timer);
    return timerId;
}

function setTrackedInterval(fn, delay, sessionId = currentSession.sessionId) {
    const intervalId = setInterval(() => {
        if (sessionId === currentSession.sessionId) {
            fn();
        } else {
            clearInterval(intervalId);
            activeTimers.delete(timer);
        }
    }, delay);

    const timer = { id: intervalId, type: 'interval' };
    activeTimers.add(timer);
    return intervalId;
}

function assertCurrentWalletOwnsSession(userAddress) {
    if (userAddress && !currentSession.address) {
        console.log('⚠️ Session not initialized, auto-starting session for:', userAddress);
        startSession(userAddress);
        return;
    }

    if (!currentSession.address || !userAddress) {
        throw new Error('No active wallet session');
    }
    if (currentSession.address !== userAddress) {
        throw new Error(`Session mismatch: expected ${currentSession.address}, got ${userAddress}`);
    }
}

// ===== EXPORTS =====

export {
    currentSession,
    activePollers,
    activeTimers,
    storage,
    generateSessionId,
    startSession,
    cancelAllPollers,
    cancelAllTimers,
    setTrackedTimeout,
    setTrackedInterval,
    assertCurrentWalletOwnsSession
};

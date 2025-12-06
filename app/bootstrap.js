// STORY-027: Bootstrap Module (app/bootstrap.js)
// Main entry point that initializes all modules and wires up the application

// Import all modules
import { themeManager, toastManager } from '../ui/core-ui.js';
import '../chat/messaging.js'; // Main messaging module (self-initializing)

// ===== APPLICATION INITIALIZATION =====

console.log('🚀 HyperGram Application Bootstrap Starting...');

// Initialize theme system
try {
    themeManager.initialize();
    console.log('✅ Theme system initialized');
} catch (error) {
    console.error('❌ Failed to initialize theme system:', error);
}

// Initialize toast notification system
try {
    toastManager.initialize();
    console.log('✅ Toast notification system initialized');
} catch (error) {
    console.error('❌ Failed to initialize toast system:', error);
}

console.log('✅ HyperGram Application Bootstrap Complete');

// Export bootstrap indicator for debugging
export const BOOTSTRAP_LOADED = true;
export const BOOTSTRAP_VERSION = 'STORY-027';

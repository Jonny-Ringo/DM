// STORY-027: UI Shell Module
// Handles theme management, toast notifications, and modal management

import { storage } from '../core/session.js';

// ===== THEME MANAGER =====

const themeManager = {
    currentTheme: 'default',
    themeLink: null,

    initialize() {
        this.themeLink = document.getElementById('theme-link');
        const savedTheme = this.getThemePreference();
        this.loadTheme(savedTheme);
        this.setupThemeSelector();
    },

    loadTheme(themeName) {
        if (!this.themeLink) {
            this.themeLink = document.createElement('link');
            this.themeLink.id = 'theme-link';
            this.themeLink.rel = 'stylesheet';
            document.head.appendChild(this.themeLink);
        }

        this.themeLink.href = `themes/${themeName}.css`;
        this.currentTheme = themeName;
        this.saveThemePreference(themeName);

        this.updateSkinsModal(themeName);

        console.log(`🎨 Theme changed to: ${themeName}`);
    },

    setupThemeSelector() {
        console.log('🎨 Setting up theme selector...');
        this.setupOptionsMenu();
        this.setupSkinsModal();
        console.log('✅ Theme selector setup complete');
    },

    setupOptionsMenu() {
        const optionsBtn = document.getElementById('optionsBtn');
        const optionsDropdown = document.getElementById('optionsDropdown');

        if (optionsBtn && optionsDropdown) {
            const newOptionsBtn = optionsBtn.cloneNode(true);
            optionsBtn.parentNode.replaceChild(newOptionsBtn, optionsBtn);

            const newOptionsDropdown = optionsDropdown.cloneNode(true);
            optionsDropdown.parentNode.replaceChild(newOptionsDropdown, optionsDropdown);

            const freshOptionsBtn = document.getElementById('optionsBtn');
            const freshOptionsDropdown = document.getElementById('optionsDropdown');

            freshOptionsBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                const isOpen = freshOptionsDropdown.classList.contains('open');

                if (isOpen) {
                    this.closeOptionsMenu();
                } else {
                    this.openOptionsMenu();
                }
            });

            freshOptionsDropdown.addEventListener('click', (e) => {
                const item = e.target.closest('.options-item');
                if (item && !item.hasAttribute('disabled')) {
                    const action = item.dataset.action;
                    console.log('🎯 Options item clicked:', action);
                    this.handleOptionAction(action);
                    this.closeOptionsMenu();
                } else if (item && item.hasAttribute('disabled')) {
                    console.log('🚫 Disabled option clicked:', item.dataset.action);
                }
            });

            document.addEventListener('click', () => {
                this.closeOptionsMenu();
            });
        } else {
            console.error('❌ Options menu elements not found!', { optionsBtn, optionsDropdown });
        }
    },

    openOptionsMenu() {
        console.log('📂 Opening Options menu...');
        const optionsBtn = document.getElementById('optionsBtn');
        const optionsDropdown = document.getElementById('optionsDropdown');

        if (optionsBtn && optionsDropdown) {
            optionsBtn.classList.add('open');
            optionsDropdown.classList.add('open');
            console.log('✅ Options menu opened');
        } else {
            console.error('❌ Cannot open Options menu - elements not found');
        }
    },

    closeOptionsMenu() {
        const optionsBtn = document.getElementById('optionsBtn');
        const optionsDropdown = document.getElementById('optionsDropdown');

        if (optionsBtn && optionsDropdown) {
            optionsBtn.classList.remove('open');
            optionsDropdown.classList.remove('open');
        }
    },

    handleOptionAction(action) {
        switch (action) {
            case 'skins':
                this.openSkinsModal();
                break;
            case 'contacts':
                // Note: openContactsModal is in contacts module, will be wired in bootstrap
                if (typeof window.openContactsModal === 'function') {
                    window.openContactsModal();
                }
                break;
        }
    },

    setupSkinsModal() {
        const modal = document.getElementById('skinsModal');
        const closeBtn = document.getElementById('closeSkinsModal');
        const skinOptions = document.querySelectorAll('.skin-option');

        if (closeBtn) {
            closeBtn.addEventListener('click', () => {
                this.closeSkinsModal();
            });
        }

        if (modal) {
            modal.addEventListener('click', (e) => {
                if (e.target === modal) {
                    this.closeSkinsModal();
                }
            });

            document.addEventListener('keydown', (e) => {
                if (e.key === 'Escape' && modal.classList.contains('open')) {
                    this.closeSkinsModal();
                }
            });
        }

        skinOptions.forEach(option => {
            option.addEventListener('click', () => {
                const theme = option.dataset.theme;
                this.loadTheme(theme);
            });
        });

        this.updateSkinsModal(this.currentTheme);
    },

    openSkinsModal() {
        const modal = document.getElementById('skinsModal');
        if (modal) {
            modal.classList.add('open');
            this.updateSkinsModal(this.currentTheme);
        }
    },

    closeSkinsModal() {
        const modal = document.getElementById('skinsModal');
        if (modal) {
            modal.classList.remove('open');
        }
    },

    updateSkinsModal(themeName) {
        const skinOptions = document.querySelectorAll('.skin-option');
        skinOptions.forEach(option => {
            if (option.dataset.theme === themeName) {
                option.classList.add('selected');
            } else {
                option.classList.remove('selected');
            }
        });
    },

    saveThemePreference(themeName) {
        localStorage.setItem('hyperGramTheme', themeName);
    },

    getThemePreference() {
        return localStorage.getItem('hyperGramTheme') || 'default';
    },

    getAvailableThemes() {
        return [
            { value: 'default', name: 'Light Mode' },
            { value: 'dark-mode', name: 'Dark Mode' },
            { value: 'dark', name: 'Midnight' },
            { value: 'neon', name: 'Cyber' },
            { value: 'retro98', name: 'Retro98' }
        ];
    }
};

// ===== TOAST MANAGER =====

const toastManager = {
    container: null,
    toastCount: 0,

    initialize() {
        this.container = document.getElementById('toastContainer');
        if (!this.container) {
            console.error('❌ Toast container not found!');
            return false;
        }
        console.log('✅ Toast system initialized');
        return true;
    },

    show(message, type = 'info', duration = 4000) {
        if (!this.container && !this.initialize()) {
            console.error('❌ Cannot show toast - container not available');
            return;
        }

        const toast = this.createToast(message, type);
        this.container.appendChild(toast);

        requestAnimationFrame(() => {
            toast.classList.add('toast-show');
        });

        setTimeout(() => {
            this.removeToast(toast);
        }, duration);

        return toast;
    },

    createToast(message, type) {
        const toast = document.createElement('div');
        this.toastCount++;

        toast.className = `toast toast-${type}`;
        toast.setAttribute('data-toast-id', this.toastCount);

        const icon = this.getIcon(type);

        const template = document.getElementById('toastTemplate');
        const content = template.content.cloneNode(true);
        content.querySelector('.toast-icon').textContent = icon;

        const messageElement = content.querySelector('.toast-message');
        if (typeof message === 'string') {
            messageElement.textContent = message;
        } else if (message instanceof Node) {
            messageElement.appendChild(message);
        }

        const closeBtn = content.querySelector('.toast-close');
        closeBtn.addEventListener('click', () => {
            this.removeToast(toast);
        });

        toast.appendChild(content);

        // Click anywhere on toast to close (optional)
        toast.addEventListener('click', () => {
            this.removeToast(toast);
        });

        return toast;
    },

    getIcon(type) {
        const icons = {
            'success': '✓',
            'error': '✕',
            'warning': '⚠',
            'info': 'ℹ'
        };
        return icons[type] || icons.info;
    },

    removeToast(toast) {
        if (!toast || !toast.parentNode) return;

        toast.classList.add('toast-hide');

        setTimeout(() => {
            if (toast.parentNode) {
                toast.parentNode.removeChild(toast);
            }
        }, 300); // Match CSS animation duration
    },

    clearAll() {
        if (!this.container) return;

        const toasts = this.container.querySelectorAll('.toast');
        toasts.forEach(toast => this.removeToast(toast));
    }
};

function showToast(message, type = 'info', duration = 4000) {
    return toastManager.show(message, type, duration);
}

// ===== MAIN INTERFACE HELPERS =====

function showMainInterface(userAddress, walletType) {
    document.getElementById('loginScreen').classList.add('hidden');
    document.getElementById('sidebar').classList.add('flex');
    document.getElementById('chatArea').classList.add('flex');

    themeManager.setupThemeSelector();

    const walletTypeLabel = walletType === 'wander-connect' ? 'Wander Connect' : 'Wander Extension';
    const walletIcon = walletType === 'wander-connect' ? '🔗' : '🌍';
    const userAddressElement = document.getElementById('userAddress');
    const walletIconElement = userAddressElement.querySelector('.wallet-icon');
    const walletAddressElement = userAddressElement.querySelector('.wallet-address');
    const disconnectBtn = userAddressElement.querySelector('.disconnect-wallet-btn');

    walletIconElement.textContent = walletIcon;
    walletAddressElement.textContent = `${userAddress.slice(0, 20)}... (${walletTypeLabel})`;
    disconnectBtn.style.display = 'inline';
}

function hideMainInterface() {
    document.getElementById('loginScreen').classList.remove('hidden');
    document.getElementById('sidebar').classList.remove('flex');
    document.getElementById('chatArea').classList.remove('flex');
}

// ===== WALLET APPROVAL OVERLAY =====

function showWalletApprovalOverlay(message, color = '#0088cc') {
    hideWalletApprovalOverlay();

    const overlay = document.getElementById('walletApprovalOverlay');
    const messageSpan = document.getElementById('approvalMessage');
    messageSpan.textContent = message;

    const dots = overlay.querySelectorAll('.approval-dot');
    dots.forEach(dot => {
        dot.style.background = color;
    });

    overlay.style.color = color;
    overlay.style.borderColor = color;
    overlay.style.display = 'block';
}

function hideWalletApprovalOverlay() {
    const overlay = document.getElementById('walletApprovalOverlay');
    if (overlay) {
        overlay.style.display = 'none';
    }
}

// ===== EXPORTS =====

export {
    themeManager,
    toastManager,
    showToast,
    showMainInterface,
    hideMainInterface,
    showWalletApprovalOverlay,
    hideWalletApprovalOverlay
};

// STORY-027: Contacts Module
// Handles contacts model, encryption, sync with AO, and UI rendering

import { storage } from '../core/session.js';
import { ao as coreAo, userProcessId as coreUserProcessId, userAddress as coreUserAddress, wallet as coreWallet } from '../core/wallet-login.js';
import { showToast } from '../ui/core-ui.js';
import { createSigner } from '@permaweb/aoconnect/browser';

// ===== CONTACTS STATE =====

let userContacts = [];
let contactsStateHash = '';

// ===== HELPER FUNCTIONS =====

function generateContactsStateHash(contacts) {
    return btoa(JSON.stringify(contacts.map(c => ({ name: c.name, address: c.address })))).slice(0, 16);
}

function loadLocalContacts() {
    try {
        const userAddr = window.currentWallet?.address;
        if (!userAddr) return { contacts: [], stateHash: '' };

        const data = storage.get(userAddr, 'contacts', null);
        if (data) {
            return {
                contacts: data.contacts || [],
                stateHash: data.stateHash || ''
            };
        }
        return { contacts: [], stateHash: '' };
    } catch (error) {
        console.error('❌ Failed to load local contacts:', error);
        return { contacts: [], stateHash: '' };
    }
}

function saveLocalContacts(contacts, stateHash) {
    try {
        const userAddr = window.currentWallet?.address;
        if (!userAddr) return false;

        storage.set(userAddr, 'contacts', {
            contacts: contacts,
            stateHash: stateHash,
            lastUpdated: Date.now()
        });
        console.log('💾 Contacts saved to namespaced storage:', contacts.length);
        return true;
    } catch (error) {
        console.error('❌ Failed to save local contacts:', error);
        return false;
    }
}

// ===== ENCRYPTION/DECRYPTION =====

async function encryptContactsBlob(contactsJSON) {
    try {
        if (!coreWallet) {
            throw new Error('Wallet not available. Please reconnect your coreWallet.');
        }

        console.log('🔐 Encrypting contacts with hybrid AES + RSA, size:', contactsJSON.length, 'bytes');

        const aesKey = await crypto.subtle.generateKey(
            { name: 'AES-GCM', length: 256 },
            true,
            ['encrypt', 'decrypt']
        );

        const iv = crypto.getRandomValues(new Uint8Array(12));
        const contactsData = new TextEncoder().encode(contactsJSON);
        const encryptedContactsBuffer = await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv: iv },
            aesKey,
            contactsData
        );

        const exportedAESKey = await crypto.subtle.exportKey('raw', aesKey);

        const encryptedAESKey = await coreWallet.encrypt(
            new Uint8Array(exportedAESKey),
            { name: 'RSA-OAEP', hash: 'SHA-256' }
        );
        const result = {
            encryptedData: btoa(String.fromCharCode(...new Uint8Array(encryptedContactsBuffer))),
            encryptedKey: btoa(String.fromCharCode(...new Uint8Array(encryptedAESKey))),
            iv: btoa(String.fromCharCode(...iv))
        };

        console.log('✅ Contacts encrypted successfully with hybrid encryption');
        return result;
    } catch (error) {
        console.error('❌ Error encrypting contacts:', error);
        throw new Error(`Failed to encrypt contacts: ${error.message}`);
    }
}

async function decryptContactsBlob(encryptedContactsData) {
    try {
        if (!encryptedContactsData) {
            return [];
        }

        if (!coreWallet) {
            console.warn('⚠️ No coreWallet available for decryption');
            return [];
        }

        console.log('🔐 Decrypting contacts using hybrid decryption...');

        let encryptedData, encryptedKey, iv;

        if (Array.isArray(encryptedContactsData)) {
            console.warn('⚠️ Legacy RSA format detected, trying direct decryption');
            const encryptedArray = new Uint8Array(encryptedContactsData);
            const decryptedData = await coreWallet.decrypt(encryptedArray, { name: 'RSA-OAEP', hash: 'SHA-256' });
            const contactsJSON = new TextDecoder().decode(decryptedData);
            return JSON.parse(contactsJSON);

        } else if (typeof encryptedContactsData === 'object' && encryptedContactsData.encryptedData) {
            encryptedData = encryptedContactsData.encryptedData;
            encryptedKey = encryptedContactsData.encryptedKey;
            iv = encryptedContactsData.iv;

        } else {
            console.warn('⚠️ Unknown encrypted contacts format');
            return [];
        }

        const encryptedKeyArray = new Uint8Array(
            atob(encryptedKey).split('').map(c => c.charCodeAt(0))
        );

        const decryptedAESKeyBuffer = await coreWallet.decrypt(
            encryptedKeyArray,
            { name: 'RSA-OAEP', hash: 'SHA-256' }
        );

        const aesKey = await crypto.subtle.importKey(
            'raw',
            decryptedAESKeyBuffer,
            { name: 'AES-GCM' },
            false,
            ['decrypt']
        );

        const encryptedContactsBuffer = new Uint8Array(
            atob(encryptedData).split('').map(c => c.charCodeAt(0))
        );
        const ivArray = new Uint8Array(
            atob(iv).split('').map(c => c.charCodeAt(0))
        );

        const decryptedContactsBuffer = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: ivArray },
            aesKey,
            encryptedContactsBuffer
        );

        const contactsJSON = new TextDecoder().decode(decryptedContactsBuffer);
        console.log('✅ Contacts decrypted successfully with hybrid decryption');
        return JSON.parse(contactsJSON);

    } catch (error) {
        console.error('❌ Failed to decrypt contacts blob:', error);
        console.error('❌ Decrypt error details:', error.message);
        return [];
    }
}

// ===== SYNC WITH AO =====

async function sendContactsUpdate(contacts) {
    try {
        if (!coreUserProcessId) throw new Error('No user process available');

        const newStateHash = generateContactsStateHash(contacts);

        console.log('🔐 Encrypting contacts array:', contacts.length, 'contacts');
        const contactsJSON = JSON.stringify(contacts);
        const encryptedContactsBlob = await encryptContactsBlob(contactsJSON);

        const updateData = {
            encryptedContacts: encryptedContactsBlob,
            stateHash: newStateHash
        };

        const messageId = await coreAo.message({
            process: coreUserProcessId,
            tags: [{ name: 'Action', value: 'update-contacts' }],
            signer: createSigner(coreWallet),
            data: JSON.stringify(updateData)
        });

        const { Messages } = await coreAo.result({
            message: messageId,
            process: coreUserProcessId
        });

        if (Messages && Messages.length > 0) {
            const dataTag = Messages[0].Tags?.find(tag => tag.name === 'Data');
            const responseData = dataTag?.value || Messages[0].Data;

            if (responseData) {
                const response = JSON.parse(responseData);
                if (response.status === 'success') {
                    contactsStateHash = newStateHash;
                    saveLocalContacts(contacts, newStateHash);
                    console.log('✅ Contacts updated successfully on server');
                    return true;
                }
            }
        }
        throw new Error('Server update failed');
    } catch (error) {
        console.error('❌ Failed to send contacts update:', error);
        throw error;
    }
}

async function addContact(contactData) {
    try {
        if (!contactData.name || !contactData.address) {
            throw new Error('Name and address are required');
        }

        if (!/^[A-Za-z0-9_-]{43}$/.test(contactData.address.trim())) {
            throw new Error('Invalid Arweave address format');
        }

        const existingContact = userContacts.find(c => c.address === contactData.address.trim());
        if (existingContact) {
            throw new Error(`A contact with this address already exists: ${existingContact.name}`);
        }

        if (!window.currentWallet?.coreWallet || !coreUserAddress) {
            throw new Error('Wallet encryption not available. Please try reconnecting your coreWallet.');
        }

        const newContact = {
            id: Date.now().toString(),
            name: contactData.name.trim(),
            address: contactData.address.trim(),
            email: contactData.email ? contactData.email.trim() : '',
            phone: contactData.phone ? contactData.phone.trim() : '',
            twitter: contactData.twitter ? contactData.twitter.trim() : '',
            linkedin: contactData.linkedin ? contactData.linkedin.trim() : '',
            company: contactData.company ? contactData.company.trim() : '',
            website: contactData.website ? contactData.website.trim() : '',
            notes: contactData.notes ? contactData.notes.trim() : '',
            tags: contactData.tags ? contactData.tags.split(',').map(tag => tag.trim()).filter(tag => tag) : [],
            createdAt: Date.now(),
            updatedAt: Date.now()
        };

        userContacts.push(newContact);

        try {
            await sendContactsUpdate(userContacts);
            console.log('✅ Contact added and synced:', newContact.name);
            return newContact;
        } catch (serverError) {
            userContacts.pop();
            console.error('❌ Server sync failed, contact not saved:', serverError);
            throw new Error('Failed to sync contact to server: ' + serverError.message);
        }

    } catch (error) {
        console.error('❌ Failed to add contact:', error);
        throw error;
    }
}

function handleContactsData(contactsData, serverStateHash) {
    try {
        const localData = loadLocalContacts();

        if (serverStateHash && serverStateHash === localData.stateHash && localData.contacts.length > 0) {
            userContacts = localData.contacts;
            contactsStateHash = serverStateHash;
            console.log('✅ Using local contacts cache:', userContacts.length);
            return;
        }

        if (contactsData && contactsData.encryptedData) {
            console.log('🔐 Decrypting contacts blob from server');
            decryptContactsBlob(contactsData).then(decryptedContacts => {
                userContacts = decryptedContacts || [];
                contactsStateHash = serverStateHash || '';
                saveLocalContacts(userContacts, serverStateHash);
                console.log('✅ Contacts loaded from server:', userContacts.length);
            }).catch(error => {
                console.error('❌ Failed to decrypt server contacts blob:', error);
                userContacts = localData.contacts;
                contactsStateHash = localData.stateHash;
            });
        } else {
            userContacts = localData.contacts;
            contactsStateHash = localData.stateHash;
            console.log('📦 Using local contacts (no server Data):', userContacts.length);
        }
    } catch (error) {
        console.error('❌ Failed to handle contacts Data:', error);
    }
}

// ===== UI FUNCTIONS =====

function renderContactsList(containerId, searchTerm = '') {
    const container = document.getElementById(containerId);
    if (!container) return;

    let filteredContacts = userContacts;
    if (searchTerm) {
        filteredContacts = userContacts.filter(contact =>
            contact.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
            contact.address.toLowerCase().includes(searchTerm.toLowerCase()) ||
            contact.tags.some(tag => tag.toLowerCase().includes(searchTerm.toLowerCase()))
        );
    }

    if (filteredContacts.length === 0) {
        const template = document.getElementById('emptyContactsTemplate');
        container.innerHTML = '';
        container.appendChild(template.content.cloneNode(true));
        return;
    }

    container.innerHTML = '';

    const template = document.getElementById('contactItemTemplate');

    filteredContacts.forEach(contact => {
        const contactElement = template.content.cloneNode(true);
        const contactItem = contactElement.querySelector('.contact-item');

        contactItem.setAttribute('data-contact-id', contact.id);
        contactElement.querySelector('.contact-name').textContent = contact.name;
        contactElement.querySelector('.contact-address').textContent = contact.address;

        const companyElement = contactElement.querySelector('.contact-company');
        if (contact.company) {
            companyElement.textContent = contact.company;
            companyElement.style.display = '';
        } else {
            companyElement.style.display = 'none';
        }

        const emailElement = contactElement.querySelector('.contact-email');
        if (contact.email) {
            emailElement.querySelector('span').textContent = contact.email;
            emailElement.style.display = '';
        } else {
            emailElement.style.display = 'none';
        }

        const phoneElement = contactElement.querySelector('.contact-phone');
        if (contact.phone) {
            phoneElement.querySelector('span').textContent = contact.phone;
            phoneElement.style.display = '';
        } else {
            phoneElement.style.display = 'none';
        }

        const twitterElement = contactElement.querySelector('.contact-twitter');
        if (contact.twitter) {
            twitterElement.querySelector('span').textContent = contact.twitter;
            twitterElement.style.display = '';
        } else {
            twitterElement.style.display = 'none';
        }

        const linkedinElement = contactElement.querySelector('.contact-linkedin');
        if (contact.linkedin) {
            linkedinElement.querySelector('a').href = contact.linkedin;
            linkedinElement.style.display = '';
        } else {
            linkedinElement.style.display = 'none';
        }

        const websiteElement = contactElement.querySelector('.contact-website');
        if (contact.website) {
            websiteElement.querySelector('a').href = contact.website;
            websiteElement.style.display = '';
        } else {
            websiteElement.style.display = 'none';
        }

        const notesElement = contactElement.querySelector('.contact-notes');
        if (contact.notes) {
            notesElement.textContent = contact.notes;
            notesElement.style.display = '';
        } else {
            notesElement.style.display = 'none';
        }

        const tagsContainer = contactElement.querySelector('.contact-tags');
        if (contact.tags.length > 0) {
            tagsContainer.innerHTML = '';
            const tagTemplate = document.getElementById('contactTagTemplate');
            contact.tags.forEach(tag => {
                const tagElement = tagTemplate.content.cloneNode(true);
                tagElement.querySelector('.contact-tag').textContent = tag;
                tagsContainer.appendChild(tagElement);
            });
            tagsContainer.style.display = '';
        } else {
            tagsContainer.style.display = 'none';
        }

        const chatBtn = contactElement.querySelector('.contact-chat-btn');
        chatBtn.addEventListener('click', () => selectContactForChat(contact.address, contact.name));

        const editBtn = contactElement.querySelector('.contact-edit-btn');
        editBtn.addEventListener('click', () => {
            console.log('Edit contact:', contact.id);
        });

        const moreBtn = contactElement.querySelector('.contact-more-btn');
        moreBtn.addEventListener('click', () => {
            console.log('More actions for contact:', contact.id);
        });

        container.appendChild(contactElement);
    });
}

function renderContactPickerList(searchTerm = '') {
    const container = document.getElementById('contactSelectorList');
    if (!container) return;

    let filteredContacts = userContacts;
    if (searchTerm) {
        filteredContacts = userContacts.filter(contact =>
            contact.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
            contact.address.toLowerCase().includes(searchTerm.toLowerCase())
        );
    }

    if (filteredContacts.length === 0) {
        const template = document.getElementById('emptyContactPickerTemplate');
        container.innerHTML = '';
        container.appendChild(template.content.cloneNode(true));
        return;
    }

    container.innerHTML = '';
    const template = document.getElementById('contactPickerItemTemplate');

    filteredContacts.forEach(contact => {
        const contactElement = template.content.cloneNode(true);
        const contactItem = contactElement.querySelector('.contact-item');

        contactItem.setAttribute('data-address', contact.address);
        contactItem.setAttribute('data-name', contact.name);
        contactElement.querySelector('.contact-name').textContent = contact.name;
        contactElement.querySelector('.contact-address').textContent = contact.address;

        container.appendChild(contactElement);
    });
}

function selectContactForChat(address, name) {
    if (window.currentMemberFieldId !== undefined) {
        const input = document.getElementById(`memberAddress${window.currentMemberFieldId}`);
        if (input) {
            input.value = address;
            delete window.currentMemberFieldId;
            closeContactPickerModal();
            console.log('✅ Selected contact for member field:', name);
        }
    } else {
        const recipientInput = document.getElementById('recipientAddress');
        if (recipientInput) {
            recipientInput.value = address;
            closeContactPickerModal();
            console.log('✅ Selected contact for chat:', name);
        }
    }
}

function openContactsModal() {
    const modal = document.getElementById('contactsModal');
    if (modal) {
        modal.classList.add('open');
        renderContactsList('contactsList');
        console.log('📱 Contacts modal opened');
    }
}

function closeContactsModal() {
    const modal = document.getElementById('contactsModal');
    if (modal) {
        modal.classList.remove('open');
        console.log('📱 Contacts modal closed');
    }
}

function openAddContactModal() {
    const modal = document.getElementById('addContactModal');
    if (modal) {
        modal.classList.add('open');
        document.getElementById('addContactForm').reset();
        console.log('📱 Add contact modal opened');
    }
}

function closeAddContactModal() {
    const modal = document.getElementById('addContactModal');
    if (modal) {
        modal.classList.remove('open');
        console.log('📱 Add contact modal closed');
    }
}

function openContactPickerModal() {
    const modal = document.getElementById('contactSelectorModal');
    if (modal) {
        modal.classList.add('open');
        renderContactPickerList();
        console.log('📱 Contact picker modal opened');
    }
}

function closeContactPickerModal() {
    const modal = document.getElementById('contactSelectorModal');
    if (modal) {
        modal.classList.remove('open');
        console.log('📱 Contact picker modal closed');
    }
}

// ===== EXPORTS =====

export {
    userContacts,
    contactsStateHash,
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
};

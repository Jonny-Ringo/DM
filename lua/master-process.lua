-- HyperGram Master Process - Ultra-lightweight user-to-process mapping
-- This process only handles user registration and spawning child processes

json = require("json")

-- Version Information
MASTER_VERSION = "A01"
USER_PROCESS_VERSION = "A01"
FRONTEND_VERSION = "A01"
BUILD_VERSION = MASTER_VERSION .. "-" .. USER_PROCESS_VERSION .. "-" .. FRONTEND_VERSION

-- Enhanced storage - user address to process structure mapping
UserProcessMap = UserProcessMap or {}

-- Track users currently spawning to prevent duplicate spawns
UsersCurrentlySpawning = UsersCurrentlySpawning or {}

-- STORY-021: Provisioning state tracking
Members = Members or {}

-- STORY-021: Generate secure random nonce
function new_nonce()
    local chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
    local nonce = ""
    for i = 1, 32 do
        local rand = math.random(1, #chars)
        nonce = nonce .. chars:sub(rand, rand)
    end
    return nonce
end

-- STORY-021: Generate capability token
function mk_cap(owner)
    return "cap_" .. owner:sub(1, 8) .. "_" .. tostring(os.time()) .. "_" .. tostring(math.random(10000, 99999))
end

-- STORY-021: Simple hash function (sha256 placeholder - use available crypto lib)
function hash(str)
    -- For now, use a simple hash - in production use proper SHA256
    -- AO may have crypto.sha256 available
    if type(crypto) == "table" and type(crypto.sha256) == "function" then
        return crypto.sha256(str)
    end
    -- Fallback: simple string hash (NOT cryptographically secure)
    local h = 0
    for i = 1, #str do
        h = (h * 31 + string.byte(str, i)) % 2^32
    end
    return tostring(h)
end

-- Helper function to format elapsed time in human-readable format
function formatElapsedTime(milliseconds)
    local seconds = math.floor(milliseconds / 1000)
    local minutes = math.floor(seconds / 60)
    local hours = math.floor(minutes / 60)

    if hours > 0 then
        return string.format("%dh %dm %ds", hours, minutes % 60, seconds % 60)
    elseif minutes > 0 then
        return string.format("%dm %ds", minutes, seconds % 60)
    else
        return string.format("%ds", seconds)
    end
end

-- Helper function to ensure user has proper structure
function ensureUserStructure(userAddress)
    if not UserProcessMap[userAddress] then
        -- New user - create empty structure
        UserProcessMap[userAddress] = {
            BUILD_VERSION = MASTER_VERSION .. "-" .. USER_PROCESS_VERSION .. "-" .. FRONTEND_VERSION,
            ownedProcesses = {},
            recipientProcesses = {}
        }
        print("📋 MASTER: Created new user structure for: " .. userAddress)
    end
end

-- Helper function to add recipient access
function addRecipientAccess(userAddress, processId)
    ensureUserStructure(userAddress)
    
    -- Check if user already owns this process (no need to add as recipient)
    for _, ownedProcessId in ipairs(UserProcessMap[userAddress].ownedProcesses) do
        if ownedProcessId == processId then
            print("⚠️ MASTER: User " .. userAddress .. " already owns process " .. processId .. " - skipping recipient access")
            return false
        end
    end
    
    -- Check if already exists in recipient list
    for _, existingProcessId in ipairs(UserProcessMap[userAddress].recipientProcesses) do
        if existingProcessId == processId then
            return false -- Already exists
        end
    end
    
    -- Add new recipient process
    table.insert(UserProcessMap[userAddress].recipientProcesses, processId)
    print("📨 MASTER: Added recipient access for " .. userAddress .. " to process: " .. processId)
    return true
end

-- Process spawning configuration
local CHILD_MODULE_ID = nil  -- Will be set to the same module ID as this process
local SCHEDULER_ADDRESS = "IYvbqGHMWZwpnTQEgDDv7S4C7uXORRwuAb7qGjBGGE4"
local AUTHORITY_ADDRESS = "fcoN_xJeisVsPXA-trzVAuIiqO3ydLQxM-L4XbrQKzY, lEujyTtQGBP0mjL5J68amXIYhBUu6mSP2c8Yeqvzgxo"

-- Note: Removed synchronous spawnUserProcess function - now using async approach with Spawned/ProcessReady handlers

-- Function to inject handlers into child process
function setupUserProcessHandlers(processId, userAddress)
    print("⚙️ MASTER: Setting up handlers for process: " .. processId)
    
    -- Create the complete handler code for the child process
    local handlerCode = [[
        -- Child Process - User's Personal Messaging Process
        json = require("json")

        -- Version Information
        MASTER_VERSION = MASTER_VERSION or "A01"
        USER_PROCESS_VERSION = USER_PROCESS_VERSION or "A01"
        FRONTEND_VERSION = FRONTEND_VERSION or "A01"
        BUILD_VERSION = MASTER_VERSION .. "-" .. USER_PROCESS_VERSION .. "-" .. FRONTEND_VERSION

        -- Set the fixed owner address
        Owner = "_mI4yx17CeHplIAJfMQwYACY4pAs6t8DMULvm0RsFFg"

        local OWNER_ADDRESS = "]] .. userAddress .. [["

        -- Set the user this process serves
        local USER_ADDRESS = "]] .. userAddress .. [["
        
        -- User profile storage (all user Data lives here)
        UserProfile = {
            owner = USER_ADDRESS,
            signerPublicKey = "",
            nickname = "",
            personalDetails = {},
            contacts = {},
            contactsStateHash = "",
            createdAt = ]] .. os.time() .. [[,
            lastLogin = ]] .. os.time() .. [[
        }
        
        -- Initialize storage tables (same as original messenger.lua)
        chats_storage = chats_storage or {}
        members_registry =members_registry or {}
        processed_message_ids = processed_message_ids or {}
        chats_registry_json = chats_registry_json or {}

        -- STORY-001: Reaction deduplication index
        -- reactions_index[chat_id][messageId][emoji][address] = true
        reactions_index = reactions_index or {}
        
        
        -- Copy all functions from original messenger.lua
        function update_chats_registry_json()
            if chats_storage then
                chats_registry_json = json.encode(chats_storage)
            else
                chats_registry_json = "{}"
            end
        end
        
        function get_chat_process(chat_id)
            if chats_storage[chat_id] then
                return chats_storage[chat_id].process_id or chat_id
            end
            return ""
        end
        
        function get_chat_messages(chat_id)
            if chats_storage[chat_id] then
                return json.encode(chats_storage[chat_id].messages or {})
            end
            return "[]"
        end
        
        function cleanup_processed_messages()
            local count = 0
            for _ in pairs(processed_message_ids) do
                count = count + 1
            end
            
            if count > 1000 then
                local to_remove = {}
                local current_time = os.time()
                
                for msg_id, Data in pairs(processed_message_ids) do
                    if current_time - Data.timestamp > 3600 then
                        table.insert(to_remove, msg_id)
                    end
                end
                
                for _, msg_id in ipairs(to_remove) do
                    processed_message_ids[msg_id] = nil
                end
                
                print("🧹 CHILD: Cleaned up " .. #to_remove .. " old processed message IDs")
            end
        end
        
        function add_member_to_chat(chat_id, member_address)
            if not chats_storage[chat_id] then
                return false, "Chat not found"
            end
            
            for _, member in ipairs(chats_storage[chat_id].members) do
                if member.address == member_address then
                    return false, "Already a member"
                end
            end
            
            if not members_registry[member_address] then
                members_registry[member_address] = {
                    name = member_address:sub(1, 8) .. "...",
                    address = member_address,
                    date_joined = os.time(),
                    avatar = nil,
                    public_key = nil
                }
            end
            
            table.insert(chats_storage[chat_id].members, {
                address = member_address,
                name = members_registry[member_address].name,
                date_joined = os.time(),
                role = "member"
            })

            chats_storage[chat_id].last_activity = os.time()
            update_chats_registry_json()

            return true, "Member added successfully"
        end
        
        function get_chat_members(chat_id)
            if chats_storage[chat_id] then
                return chats_storage[chat_id].members
            end
            return {}
        end
        
        -- Handler: Create Chat (with owner validation)
        Handlers.add('CreateChat', 'create-chat', function(msg)
            if msg.From ~= USER_ADDRESS then
                print("❌ CHILD: Create chat denied - wrong user. Expected: " .. USER_ADDRESS .. ", Got: " .. msg.From)
                return
            end

            print("✅ CHILD: Create chat request from authorized user: " .. msg.From)

            -- Parse members from Data field (moved from tag to avoid header size limits)
            local nickname = msg.Nickname or msg.Tags.Nickname or "New Chat"
            local members = nil

            if msg.Data and msg.Data ~= "" then
                local success, dataObj = pcall(json.decode, msg.Data)
                if success and dataObj and dataObj.members then
                    members = dataObj.members
                end
            end

            -- Fallback to tag for backwards compatibility
            if not members then
                local membersJson = msg.Tags.Members or msg.Members
                if membersJson then
                    members = json.decode(membersJson)
                end
            end

            print("📋 CHILD: Chat creation parameters:")
            print("   • Members count: " .. tostring(members and #members or 0))
            print("   • Nickname: " .. tostring(nickname))
            print("   • From: " .. tostring(msg.From))

            if not members then
                print("❌ CHILD: No members provided - sending error")
                Send({
                    Target = msg.From,
                    Data = json.encode({status = "error", message = "No members provided"})
                })
                return
            end
            if not members or #members == 0 then
                print("❌ CHILD: Invalid members array - sending error")
                Send({
                    Target = msg.From,
                    Data = json.encode({status = "error", message = "Invalid members array"})
                })
                return
            end

            -- STORY-013C: Validate that each member has an encryptedKey
            for i, member in ipairs(members) do
                if not member.encryptedKey or member.encryptedKey == "" then
                    print("❌ CHILD: Member missing encryptedKey - index " .. i)
                    Send({
                        Target = msg.From,
                        Data = json.encode({status = "error", message = "All members must have encrypted keys"})
                    })
                    return
                end
            end
            print("✅ CHILD: All members have valid encrypted keys")
            
            local timestamp = tostring(msg.Timestamp or math.floor(os.time())):gsub("%.", "_")
            local chat_id = "chat_" .. timestamp .. "_" .. math.random(1000, 9999)

            print("🆔 CHILD: Generated chat_id: " .. chat_id)
            print("👥 CHILD: Members:")
            for i, member in ipairs(members) do
                print("   • " .. i .. ": " .. member.address)
            end

            -- Check for existing chat with same members where user is owner
            print("🔍 CHILD: Checking for existing chats with same members...")
            for existing_chat_id, chat_data in pairs(chats_storage) do
                if chat_data.owner == msg.From and chat_data.members then
                    -- Compare member lists (order independent)
                    if #chat_data.members == #members then
                        local members_match = true
                        for _, new_member in ipairs(members) do
                            local found = false
                            for _, existing_member in ipairs(chat_data.members) do
                                if new_member.address == existing_member.address then
                                    found = true
                                    break
                                end
                            end
                            if not found then
                                members_match = false
                                break
                            end
                        end

                        if members_match then
                            print("❌ CHILD: Duplicate chat detected - chat " .. existing_chat_id .. " already exists with same members")
                            Send({
                                Target = msg.From,
                                Data = json.encode({
                                    status = "error",
                                    message = "Chat with these members already exists",
                                    existing_chat_id = existing_chat_id
                                })
                            })
                            return
                        end
                    end
                end
            end
            print("✅ CHILD: No duplicate chats found, proceeding with creation")

            -- Initialize messages and state hashes tables
            local messages = {}
            local stateHashes = {}
            local messageCounts = {}

            for _, member in ipairs(members) do
                messages[member.address] = {}
                stateHashes[member.address] = ""
                messageCounts[member.address] = 0
            end

            -- Create new multi-user chat structure
            chats_storage[chat_id] = {
                id = chat_id,
                process_id = ao.id,  -- STORY-010: Use host process ID, not chat_id
                owner = msg.From,
                nickname = nickname,
                chat_type = "group",
                created = os.time(),
                lastUpdated = os.time(),
                last_activity = os.time(),

                members = members,  -- Array of {address, encryptedKey, joinedAt}
                messages = messages,  -- Table: address -> encrypted message package
                stateHashes = stateHashes,  -- Table: address -> state hash
                messageCounts = messageCounts,  -- Table: address -> count
                total_messageCount = 0,

                reactions = {},  -- Array of reaction objects
                reactionsStateHash = ""  -- For sync validation
            }

            print("✅ CHILD: Chat created successfully")
            print("💾 CHILD: Storing chat in chats_storage with key: " .. chat_id)
            print("📝 CHILD: Chat details:")
            print("   • Owner: " .. tostring(chats_storage[chat_id].owner))
            print("   • Members: " .. tostring(#members))
            print("   • Chat Type: " .. tostring(chats_storage[chat_id].chat_type))

            update_chats_registry_json()
            print("📊 CHILD: Updated chats_registry_json")

            local response_data = json.encode({
                status = "success",
                chatId = chat_id,
                message = "Chat created successfully",
                memberCount = #members
            })

            print("📤 CHILD: Sending response to " .. msg.From)
            print("📦 CHILD: Response Data: " .. response_data)

            Send({
                Target = msg.From,
                Data = response_data
            })
            
            print("✅ CHILD: Response sent successfully")

            -- Extract member addresses for master notification
            local memberAddresses = {}
            for _, member in ipairs(members) do
                table.insert(memberAddresses, member.address)
            end
            local participantsString = table.concat(memberAddresses, ",")

            -- Notify master process about chat creation for cross-process discovery
            print("📡 CHILD: Notifying master process about chat creation")
            Send({
                Target = "]] .. ao.id .. [[",
                Tags = {
                    { name = "Action", value = "NotifyChatCreated" },
                    { name = "Chat-Id", value = chat_id },
                    { name = "Participants", value = participantsString },
                    { name = "Process-Id", value = ao.id }
                },
                Data = json.encode({
                    chatId = chat_id,
                    participants = participantsString,
                    nickname = nickname,
                    creator = USER_ADDRESS
                })
            })
            
            print("📨 CHILD: Master notification sent for chat discovery")
        end)
        
        -- Handler: Update Chat Messages (with participant validation)
        Handlers.add('UpdateChatMessages', 'update-chat-messages', function(msg)
            
            local sender = msg.From
            local chat_id = msg.Tags["Chat-Id"]
            local state_hash = msg.Tags["State-Hash"]
            local message_count = tonumber(msg.Tags["Message-Count"])
            local last_updated = tonumber(msg.Tags["Last-Updated"])
            local last_message_id = msg.Tags["Last-Message-Id"]
            
            local Data = msg.Data
            local encrypted_messages = nil
            local iv = nil
            local aes_key_sender = nil
            local aes_key_recipient = nil
            local sender_address = nil
            local recipient_address = nil
            
            if Data and Data ~= "" then
                local success, messageData = pcall(json.decode, Data)
                if not success then
                    error("JSON decode failed: " .. tostring(messageData))
                end
                if type(messageData) ~= "table" then
                    error("Expected table but got " .. type(messageData) .. ": " .. tostring(messageData):sub(1, 100))
                end
                encrypted_messages = messageData.encryptedMessages
                iv = messageData.iv
                aes_key_sender = messageData.aesKeyForSender
                aes_key_recipient = messageData.aesKeyForRecipient
                sender_address = messageData.senderAddress
                recipient_address = messageData.recipientAddress
            end
            
            if last_message_id and processed_message_ids[last_message_id] then
                print("⚠️ CHILD: DUPLICATE MESSAGE DETECTED - Message ID already processed: " .. tostring(last_message_id))
                Send({
                    Target = msg.From,
                    Data = json.encode({
                        status = "duplicate",
                        message = "Message already processed",
                        messageId = last_message_id
                    })
                })
                return
            end
            
            if last_message_id then
                processed_message_ids[last_message_id] = {
                    timestamp = os.time(),
                    sender = sender,
                    chat_id = chat_id
                }
                print("✅ CHILD: Marked message as processed: " .. tostring(last_message_id))
            end
            
            local encrypted_chat_data = {
                encryptedMessages = encrypted_messages,
                iv = iv,
                aesKeyForSender = aes_key_sender,
                aesKeyForRecipient = aes_key_recipient,
                senderAddress = sender_address,
                recipientAddress = recipient_address,
                stateHash = state_hash,
                messageCount = message_count,
                lastUpdated = last_updated
            }
            
            local target_chat = nil
            local target_chat_id = nil
            
            if chat_id then
                if chats_storage[chat_id] then
                    target_chat = chats_storage[chat_id]
                    target_chat_id = chat_id
                    print("✅ CHILD: Found chat by exact match: " .. chat_id)
                else
                    for stored_chat_id, chat in pairs(chats_storage) do
                        if stored_chat_id:find(chat_id, 1, true) or chat_id:find(stored_chat_id, 1, true) then
                            target_chat = chat
                            target_chat_id = stored_chat_id
                            print("✅ CHILD: Found chat by partial match: " .. stored_chat_id)
                            break
                        end
                    end
                end
            end

            -- STORY-010: Return clear error if chat not found on this process
            if not target_chat then
                print("❌ CHILD: Chat not found - wrong host process")
                print("   • Requested chat_id: " .. tostring(chat_id))
                print("   • This process: " .. tostring(ao.id))

                Send({
                    Target = msg.From,
                    Data = json.encode({
                        status = "error",
                        code = "chat_not_found",
                        message = "Wrong host process for this chat"
                    })
                })
                return
            end

            -- Validate sender is a member of this chat
            if target_chat then
                local is_member = false
                for _, member in ipairs(target_chat.members or {}) do
                    if member.address == sender then
                        is_member = true
                        break
                    end
                end

                if not is_member then
                    print("❌ CHILD: Update messages denied - sender not a member of this chat")
                    print("   • Sender: " .. sender)

                    Send({
                        Target = msg.From,
                        Data = json.encode({
                            status = "error",
                            message = "Unauthorized: You are not a member of this chat"
                        })
                    })
                    return
                end

                print("✅ CHILD: Sender authorized as member for chat: " .. (target_chat_id or "unknown"))
            end

            -- DEBUG: Log what we found
            print("🔍 DEBUG: Chat lookup results:")
            print("  • chat_id from tag: " .. tostring(chat_id))
            print("  • target_chat found: " .. tostring(target_chat ~= nil))
            if target_chat then
                print("  • target_chat_id: " .. tostring(target_chat_id))
            end
            print("  • encrypted_chat_data: " .. tostring(encrypted_chat_data ~= nil))
            print("  • sender (msg.From): " .. tostring(sender))

            -- Also log what chats exist
            print("🔍 DEBUG: Available chats in storage:")
            local chatCount = 0
            for stored_chat_id, _ in pairs(chats_storage) do
                print("  • " .. stored_chat_id)
                chatCount = chatCount + 1
            end
            print("  • Total chats: " .. chatCount)

            if target_chat and encrypted_chat_data and sender then
                -- Store messages in sender's slot (msg.From is authoritative)
                print("📝 CHILD: Updating messages for member: " .. sender)
                target_chat.messages[sender] = { encrypted_chat_data }
                target_chat.messageCounts[sender] = tonumber(message_count) or 0
                target_chat.stateHashes[sender] = state_hash or "unknown"

                -- Recalculate total message count
                local total = 0
                for _, count in pairs(target_chat.messageCounts) do
                    total = total + count
                end
                target_chat.total_messageCount = total
                target_chat.lastUpdated = os.time()
                target_chat.last_activity = os.time()

                print("✅ CHILD: Updated member " .. sender .. " with " .. message_count .. " messages")
                
                update_chats_registry_json()
                cleanup_processed_messages()
                
                Send({
                    Target = msg.From,
                    Data = json.encode({
                        status = "success",
                        message = "Messages updated successfully",
                        chatId = target_chat_id,
                        messageCount = target_chat.total_messageCount
                    })
                })
            else
                print("❌ CHILD: ERROR - Chat not found or invalid Data")
                Send({
                    Target = msg.From,
                    Data = json.encode({
                        status = "error",
                        message = "Chat not found or invalid Data"
                    })
                })
            end
        end)
        
        -- Handler: Info (returns user's chat Data and contacts) - Allow open access
        Handlers.add('Info', 'Info', function(msg)

            update_chats_registry_json()

            -- Create response structure that preserves existing chat format
            local responseData = {}

            -- First, populate with existing chat Data (preserve original structure)
            if chats_registry_json and chats_registry_json ~= "" then
                local success, chatData = pcall(json.decode, chats_registry_json)
                if success and chatData then
                    -- Copy all chat Data to response root level (maintains backward compatibility)
                    for key, value in pairs(chatData) do
                        responseData[key] = value
                    end
                end
            end

            -- Add contacts Data as additional fields (not replacing chat structure)
            responseData._contactsData = UserProfile.contacts or {}
            responseData._contactsStateHash = UserProfile.contactsStateHash or ""

            -- Add version information
            responseData._BUILD_VERSION = BUILD_VERSION
            responseData._MASTER_VERSION = MASTER_VERSION
            responseData._USER_PROCESS_VERSION = USER_PROCESS_VERSION
            responseData._FRONTEND_VERSION = FRONTEND_VERSION

            Send({
                Target = msg.From,
                Data = json.encode(responseData)
            })

            print("📊 CHILD: Sent chat registry Data and contacts to " .. msg.From)
            print("📞 CHILD: Contacts state hash: " .. tostring(UserProfile.contactsStateHash))
        end)
        
        -- Handler: Get Messages - Allow open access for recipients
        Handlers.add('GetMessages', 'get-messages', function(msg)
            
            local chat_id = msg.chat_id or msg["chat_id"] or msg.Tags.chat_id or msg.Tags["chat_id"]
            
            if not chat_id then
                Send({
                    Target = msg.From,
                    Data = json.encode({status = "error", message = "Missing chat_id"})
                })
                return
            end
            
            if not chats_storage[chat_id] then
                Send({
                    Target = msg.From,
                    Data = json.encode({status = "error", message = "Chat not found"})
                })
                return
            end
            
            local messages = chats_storage[chat_id].messages or {}
            
            Send({
                Target = msg.From,
                Data = json.encode({
                    status = "success",
                    messages = messages,
                    count = #messages
                })
            })
            
            print("📨 CHILD: Retrieved " .. #messages .. " messages from chat " .. chat_id)
        end)
        
        -- Additional handlers (AddMember, GetMembers, UpdateMemberProfile) with owner validation
        Handlers.add('AddMember', 'add-member', function(msg)
            if msg.From ~= USER_ADDRESS then 
                print("❌ CHILD: Add member denied - wrong user. Expected: " .. USER_ADDRESS .. ", Got: " .. msg.From)
                return 
            end
            
            local chat_id = msg.chat_id or msg["chat_id"] or msg.Tags.chat_id or msg.Tags["chat_id"]
            local member_address = msg.member_address or msg.Tags.member_address
            local sender = msg.From
            
            if not chat_id or not member_address then
                Send({
                    Target = msg.From,
                    Data = json.encode({status = "error", message = "Missing chat_id or member_address"})
                })
                return
            end
            
            local success, message = add_member_to_chat(chat_id, member_address)
            
            Send({
                Target = msg.From,
                Data = json.encode({
                    status = success and "success" or "error",
                    message = message
                })
            })
        end)
        
        Handlers.add('GetMembers', 'get-members', function(msg)
            
            local chat_id = msg.chat_id or msg["chat_id"] or msg.Tags.chat_id or msg.Tags["chat_id"]
            
            if not chat_id then
                Send({
                    Target = msg.From,
                    Data = json.encode({status = "error", message = "Missing chat_id"})
                })
                return
            end
            
            local members = get_chat_members(chat_id)
            
            Send({
                Target = msg.From,
                Data = json.encode({
                    status = "success",
                    members = members
                })
            })
        end)
        
        Handlers.add('UpdateMemberProfile', 'update-member-profile', function(msg)
            if msg.From ~= USER_ADDRESS then 
                print("❌ CHILD: Update member profile denied - wrong user. Expected: " .. USER_ADDRESS .. ", Got: " .. msg.From)
                return 
            end
            
            local name = msg.name or msg.Tags.name
            local avatar = msg.avatar or msg.Tags.avatar
            local sender = msg.From
            
            if not members_registry[sender] then
                members_registry[sender] = {
                    name = sender:sub(1, 8) .. "...",
                    address = sender,
                    date_joined = os.time(),
                    avatar = nil,
                    public_key = nil
                }
            end
            
            if name then
                members_registry[sender].name = name
                
                for chat_id, chat in pairs(chats_storage) do
                    if chat.members then
                        for _, member in ipairs(chat.members) do
                            if member.address == sender then
                                member.name = name
                            end
                        end
                    end
                end
                
                update_chats_registry_json()
            end
            
            if avatar then
                members_registry[sender].avatar = avatar
            end
            
            Send({
                Target = msg.From,
                Data = json.encode({status = "success", message = "Profile updated"})
            })
        end)

        -- Handler: Update Contacts (with owner validation)
        Handlers.add('UpdateContacts', 'update-contacts', function(msg)
            if msg.From ~= USER_ADDRESS then
                print("❌ CHILD: Update contacts denied - wrong user. Expected: " .. USER_ADDRESS .. ", Got: " .. msg.From)
                return
            end

            print("✅ CHILD: Update contacts request from authorized user: " .. msg.From)

            local Data = msg.Data
            if not Data or Data == "" then
                print("❌ CHILD: No contacts Data provided")
                Send({
                    Target = msg.From,
                    Data = json.encode({status = "error", message = "No contacts Data provided"})
                })
                return
            end

            local success, contactsData = pcall(json.decode, Data)
            if not success or not contactsData then
                print("❌ CHILD: Invalid JSON Data provided")
                Send({
                    Target = msg.From,
                    Data = json.encode({status = "error", message = "Invalid contacts Data format"})
                })
                return
            end

            -- Update the user profile with encrypted contacts Data
            UserProfile.contacts = contactsData.encryptedContacts or {}
            UserProfile.contactsStateHash = contactsData.stateHash or ""

            print("✅ CHILD: Contacts updated successfully")
            print("📊 CHILD: New state hash: " .. tostring(UserProfile.contactsStateHash))

            Send({
                Target = msg.From,
                Data = json.encode({
                    status = "success",
                    message = "Contacts updated successfully",
                    stateHash = UserProfile.contactsStateHash
                })
            })
        end)

        -- Handler: Update User Process Version (with owner validation)
        Handlers.add('Update-UserVersion', 'Update-UserVersion', function(msg)
            if msg.From ~= USER_ADDRESS then
                print("❌ CHILD: Update version denied - wrong user. Expected: " .. USER_ADDRESS .. ", Got: " .. msg.From)
                Send({
                    Target = msg.From,
                    Data = json.encode({
                        status = "error",
                        message = "Unauthorized: Only the process owner can update their version"
                    })
                })
                return
            end

            print("🔄 CHILD: Version update request from authorized user: " .. msg.From)

            local newVersion = msg.Tags["New-Version"] or msg.Tags["new_version"]

            if not newVersion then
                print("❌ CHILD: Missing new version in update request")
                Send({
                    Target = msg.From,
                    Data = json.encode({
                        status = "error",
                        message = "Missing new version string"
                    })
                })
                return
            end

            -- Update the USER_PROCESS_VERSION
            USER_PROCESS_VERSION = newVersion

            -- Recalculate BUILD_VERSION
            BUILD_VERSION = MASTER_VERSION .. "-" .. USER_PROCESS_VERSION .. "-" .. FRONTEND_VERSION

            print("✅ CHILD: User process version updated")
            print("   • New USER_PROCESS_VERSION: " .. USER_PROCESS_VERSION)
            print("   • New BUILD_VERSION: " .. BUILD_VERSION)

            -- Notify master process about the build version change
            Send({
                Target = "]] .. ao.id .. [[",
                Tags = {
                    { name = "Action", value = "Update-Build" },
                    { name = "Build-Version", value = BUILD_VERSION }
                },
                Data = json.encode({
                    userProcessVersion = USER_PROCESS_VERSION,
                    buildVersion = BUILD_VERSION,
                    userAddress = USER_ADDRESS
                })
            })

            print("📡 CHILD: Notified master process of build version update")

            -- Send success response to user
            Send({
                Target = msg.From,
                Data = json.encode({
                    status = "success",
                    message = "User process version updated successfully",
                    USER_PROCESS_VERSION = USER_PROCESS_VERSION,
                    BUILD_VERSION = BUILD_VERSION
                })
            })

            print("✅ CHILD: Version update complete")
        end)

        -- Handler: Reload Handlers (from master only)
        Handlers.add('ReloadHandlers', 'ReloadHandlers', function(msg)
            -- Only accept from master process
            if msg.From ~= "]] .. ao.id .. [[" then
                print("❌ CHILD: ReloadHandlers denied - not from master")
                return
            end

            print("🔄 CHILD: Reloading handlers from master...")

            -- Evaluate the code
            local success, err = pcall(function()
                load(msg.Data)()
            end)

            if success then
                print("✅ CHILD: Handlers reloaded successfully")
            else
                print("❌ CHILD: Failed to reload handlers: " .. tostring(err))
            end
        end)

        -- Handler: Add Member (owner only) - STORY-013C compliant
        Handlers.add('AddMember', 'add-member', function(msg)
            print("👥 CHILD: Add member request from: " .. msg.From)

            local chat_id = msg.Tags["Chat-Id"] or msg.Tags["chat_id"]
            local new_member_address = msg.Tags["Member-Address"] or msg.Tags["member_address"]
            local encrypted_key = msg.Tags["Encrypted-Key"] or msg.Tags["encrypted_key"]

            -- STORY-013C: Require encryptedKey for all new members
            if not chat_id or not new_member_address or not encrypted_key then
                print("❌ CHILD: Missing required Data for add-member")
                Send({
                    Target = msg.From,
                    Data = json.encode({
                        status = "error",
                        message = "Missing chat_id, member_address, or encrypted_key"
                    })
                })
                return
            end

            local target_chat = chats_storage[chat_id]
            if not target_chat then
                print("❌ CHILD: Chat not found: " .. chat_id)
                Send({
                    Target = msg.From,
                    Data = json.encode({
                        status = "error",
                        message = "Chat not found"
                    })
                })
                return
            end

            -- STORY-013C: Owner-only enforcement - only chat owner can add members
            if msg.From ~= target_chat.owner then
                print("❌ CHILD: Add member denied - sender is not the chat owner")
                Send({
                    Target = msg.From,
                    Data = json.encode({
                        status = "error",
                        message = "Unauthorized: Only the chat owner can add members"
                    })
                })
                return
            end

            -- Check if member already exists
            for _, member in ipairs(target_chat.members) do
                if member.address == new_member_address then
                    print("⚠️ CHILD: Member already exists in chat")
                    Send({
                        Target = msg.From,
                        Data = json.encode({
                            status = "error",
                            message = "Member already exists in this chat"
                        })
                    })
                    return
                end
            end

            -- Add new member
            table.insert(target_chat.members, {
                address = new_member_address,
                encryptedKey = encrypted_key,
                joinedAt = os.time()
            })

            -- Initialize message storage for new member
            target_chat.messages[new_member_address] = {}
            target_chat.stateHashes[new_member_address] = ""
            target_chat.messageCounts[new_member_address] = 0

            target_chat.lastUpdated = os.time()

            -- Update registry
            chats_storage[chat_id] = target_chat

            update_chats_registry_json()

            print("✅ CHILD: Added member " .. new_member_address .. " to chat " .. chat_id)

            Send({
                Target = msg.From,
                Data = json.encode({
                    status = "success",
                    message = "Member added successfully",
                    chatId = chat_id,
                    memberAddress = new_member_address
                })
            })
        end)

        -- Handler: Remove Member (owner only)
        Handlers.add('RemoveMember', 'remove-member', function(msg)
            print("👥 CHILD: Remove member request from: " .. msg.From)

            local chat_id = msg.Tags["Chat-Id"] or msg.Tags["chat_id"]
            local member_address = msg.Tags["Member-Address"] or msg.Tags["member_address"]

            if not chat_id or not member_address then
                print("❌ CHILD: Missing required Data for remove-member")
                Send({
                    Target = msg.From,
                    Data = json.encode({
                        status = "error",
                        message = "Missing chat_id or member_address"
                    })
                })
                return
            end

            local target_chat = chats_storage[chat_id]
            if not target_chat then
                print("❌ CHILD: Chat not found: " .. chat_id)
                Send({
                    Target = msg.From,
                    Data = json.encode({
                        status = "error",
                        message = "Chat not found"
                    })
                })
                return
            end

            -- Validate sender is the chat owner
            if msg.From ~= target_chat.owner then
                print("❌ CHILD: Remove member denied - sender is not the chat owner")
                Send({
                    Target = msg.From,
                    Data = json.encode({
                        status = "error",
                        message = "Unauthorized: Only the chat owner can remove members"
                    })
                })
                return
            end

            -- Cannot remove the owner
            if member_address == target_chat.owner then
                print("❌ CHILD: Cannot remove chat owner")
                Send({
                    Target = msg.From,
                    Data = json.encode({
                        status = "error",
                        message = "Cannot remove the chat owner"
                    })
                })
                return
            end

            -- Find and remove member
            local member_found = false
            for i, member in ipairs(target_chat.members) do
                if member.address == member_address then
                    table.remove(target_chat.members, i)
                    member_found = true
                    break
                end
            end

            if not member_found then
                print("⚠️ CHILD: Member not found in chat")
                Send({
                    Target = msg.From,
                    Data = json.encode({
                        status = "error",
                        message = "Member not found in this chat"
                    })
                })
                return
            end

            -- Keep message history but mark as removed (optional - or delete completely)
            -- For now we'll keep the Data but they can't Send new messages

            target_chat.lastUpdated = os.time()
            target_chat.last_activity = os.time()

            update_chats_registry_json()

            print("✅ CHILD: Removed member " .. member_address .. " from chat " .. chat_id)

            Send({
                Target = msg.From,
                Data = json.encode({
                    status = "success",
                    message = "Member removed successfully",
                    chatId = chat_id,
                    memberAddress = member_address
                })
            })
        end)

        -- Handler: Add Reaction (with participant validation)
        Handlers.add('AddReaction', 'add-reaction', function(msg)
            print("🎭 CHILD: Add reaction request from: " .. msg.From)

            local chat_id = msg.Tags["Chat-Id"] or msg.Tags["chat_id"]
            local message_id = msg.Tags["Message-Id"] or msg.Tags["message_id"]
            local emoji = msg.Tags["Emoji"] or msg.Tags["emoji"]

            if not chat_id or not message_id or not emoji then
                print("❌ CHILD: Missing required reaction Data")
                Send({
                    Target = msg.From,
                    Data = json.encode({
                        status = "error",
                        message = "Missing chat_id, message_id, or emoji"
                    })
                })
                return
            end

            -- Check if chat exists
            if not chats_storage[chat_id] then
                print("❌ CHILD: Chat not found: " .. chat_id)
                Send({
                    Target = msg.From,
                    Data = json.encode({status = "error", message = "Chat not found"})
                })
                return
            end

            local chat = chats_storage[chat_id]

            -- Verify user is a member of this chat
            local is_member = false
            for _, member in ipairs(chat.members or {}) do
                if member.address == msg.From then
                    is_member = true
                    break
                end
            end

            if not is_member then
                print("❌ CHILD: User not a member in chat: " .. msg.From)
                Send({
                    Target = msg.From,
                    Data = json.encode({status = "error", message = "Not a member in this chat"})
                })
                return
            end

            -- Initialize reactions array if it doesn't exist
            if not chat.reactions then
                chat.reactions = {}
            end

            -- STORY-001: Initialize reactions index for this chat
            if not reactions_index[chat_id] then
                reactions_index[chat_id] = {}
            end
            if not reactions_index[chat_id][message_id] then
                reactions_index[chat_id][message_id] = {}
            end
            if not reactions_index[chat_id][message_id][emoji] then
                reactions_index[chat_id][message_id][emoji] = {}
            end

            -- STORY-001: Check for duplicate (messageId, emoji, address) triplet
            if reactions_index[chat_id][message_id][emoji][msg.From] then
                print("⏭️ CHILD: Duplicate reaction detected (messageId=" .. message_id .. ", emoji=" .. emoji .. ", user=" .. msg.From .. ") - no-op")
                Send({
                    Target = msg.From,
                    Data = json.encode({
                        status = "duplicate",
                        message = "Reaction already exists",
                        reactionId = nil,
                        reactionsStateHash = chat.reactionsStateHash
                    })
                })
                return
            end

            -- STORY-001: Add to deduplication index
            reactions_index[chat_id][message_id][emoji][msg.From] = true

            -- Create reaction object
            local reaction = {
                id = "reaction_" .. tostring(os.time()) .. "_" .. math.random(1000, 9999),
                messageId = message_id,
                emoji = emoji,
                reactorAddress = msg.From,
                timestamp = os.time(),
                chatId = chat_id
            }

            -- STORY-001: Always add (never update) since we dedupe on triplet
            table.insert(chat.reactions, reaction)
            print("✅ CHILD: Added new reaction for message " .. message_id)

            -- Update reactions state hash for sync validation
            local reactions_string = json.encode(chat.reactions)
            chat.reactionsStateHash = tostring(os.time()) .. "_" .. tostring(#chat.reactions)

            print("📊 CHILD: Reactions state hash updated: " .. chat.reactionsStateHash)

            Send({
                Target = msg.From,
                Data = json.encode({
                    status = "success",
                    message = "Reaction added successfully",
                    reactionId = reaction.id,
                    reactionsStateHash = chat.reactionsStateHash
                })
            })
        end)

        -- Handler: Replace Reaction (with participant validation)
        Handlers.add('ReplaceReaction', 'replace-reaction', function(msg)
            print("🔄 CHILD: Replace reaction request from: " .. msg.From)

            local chat_id = msg.Tags["Chat-Id"] or msg.Tags["chat_id"]
            local message_id = msg.Tags["Message-Id"] or msg.Tags["message_id"]
            local old_emoji = msg.Tags["Old-Emoji"] or msg.Tags["old_emoji"]
            local new_emoji = msg.Tags["New-Emoji"] or msg.Tags["new_emoji"]
            local user = msg.From

            if not chat_id or not message_id or not old_emoji or not new_emoji then
                print("❌ CHILD: Missing required parameters for replace reaction")
                Send({
                    Target = msg.From,
                    Data = json.encode({
                        status = "error",
                        message = "Missing chat_id, message_id, old_emoji, or new_emoji"
                    })
                })
                return
            end

            local chat = chats_storage[chat_id]
            if not chat then
                print("❌ CHILD: Chat not found: " .. chat_id)
                Send({
                    Target = msg.From,
                    Data = json.encode({status = "error", message = "Chat not found"})
                })
                return
            end

            -- Validate user is a participant
            local is_participant = false
            if chat.members then
                for _, member in ipairs(chat.members) do
                    if member.address == user then
                        is_participant = true
                        break
                    end
                end
            end

            if not is_participant then
                print("❌ CHILD: User not a participant in chat: " .. user)
                Send({
                    Target = msg.From,
                    Data = json.encode({status = "error", message = "User not a participant in this chat"})
                })
                return
            end

            -- Initialize reactions structures if needed
            if not chat.reactions then chat.reactions = {} end
            if not reactions_index[chat_id] then reactions_index[chat_id] = {} end
            if not reactions_index[chat_id][message_id] then reactions_index[chat_id][message_id] = {} end

            -- Remove old reaction from index
            if reactions_index[chat_id][message_id][old_emoji] then
                reactions_index[chat_id][message_id][old_emoji][user] = nil
                print("🗑️ CHILD: Removed " .. old_emoji .. " from index for user " .. user)
            end

            -- Remove old reaction from reactions array
            for i = #chat.reactions, 1, -1 do
                local r = chat.reactions[i]
                if r.messageId == message_id and r.emoji == old_emoji and r.user == user then
                    table.remove(chat.reactions, i)
                    print("🗑️ CHILD: Removed " .. old_emoji .. " from reactions array")
                    break
                end
            end

            -- Add new reaction to index
            if not reactions_index[chat_id][message_id][new_emoji] then
                reactions_index[chat_id][message_id][new_emoji] = {}
            end
            reactions_index[chat_id][message_id][new_emoji][user] = true

            -- Add new reaction to reactions array
            local reaction = {
                id = message_id .. "_" .. new_emoji .. "_" .. user .. "_" .. os.time(),
                messageId = message_id,
                emoji = new_emoji,
                user = user,
                timestamp = os.time()
            }
            table.insert(chat.reactions, reaction)

            -- Update state hash
            chat.reactionsStateHash = tostring(os.time()) .. "_" .. tostring(#chat.reactions)

            print("✅ CHILD: Replaced " .. old_emoji .. " with " .. new_emoji .. " for user " .. user)
            print("📊 CHILD: Reactions state hash updated: " .. chat.reactionsStateHash)

            Send({
                Target = msg.From,
                Data = json.encode({
                    status = "success",
                    message = "Reaction replaced successfully",
                    reactionId = reaction.id,
                    reactionsStateHash = chat.reactionsStateHash
                })
            })
        end)

        print("🎯 CHILD: Process initialized!")
        print("👤 CHILD: User this process serves: " .. USER_ADDRESS)
        print("🔒 CHILD: All handlers secured with user validation")
        print("📱 CHILD: Ready for secure messaging operations")

        -- STORY-021: Notify master with nonce-based self-registration
        -- Read spawn tags if this is a provisioned child
        local masterId = "]] .. ao.id .. [["
        local nonceHash = nil

        -- Try to read spawn tags from process initialization
        -- AO processes spawned with tags should have them accessible
        if ao and ao.env and ao.env.Process and ao.env.Process.Tags then
            masterId = ao.env.Process.Tags["MasterId"] or masterId
            nonceHash = ao.env.Process.Tags["NonceHash"]
        end

        -- Send ProcessEquipped - handlers are now installed
        if nonceHash then
            -- STORY-021: Provisioned child - Send equipped notification with nonce
            print("🔐 CHILD: Handlers installed, sending ProcessEquipped confirmation")
            Send({
                Target = masterId,
                Tags = {
                    { name = "Action", value = "ProcessEquipped" },
                    { name = "NonceHash", value = nonceHash }
                },
                Data = json.encode({ owner = USER_ADDRESS })
            })
        else
            -- Legacy flow - simple equipped notification (backward compatibility)
            print("📡 CHILD: Handlers installed, sending ProcessEquipped (legacy flow)")
            Send({
                Target = masterId,
                Tags = {
                    { name = "Action", value = "ProcessEquipped" }
                },
                Data = json.encode({ owner = USER_ADDRESS })
            })
        end
    ]]

    return handlerCode
end

-- DEV TOOL: Reload child process handlers
function reloadChild(targetProcessId)
    if targetProcessId == "all" then
        print("🔄 MASTER: Reloading ALL child processes...")
        local count = 0
        for userAddress, userInfo in pairs(UserProcessMap) do
            for _, processId in ipairs(userInfo.ownedProcesses) do
                print("  • Reloading: " .. processId .. " (user: " .. userAddress .. ")")

                -- Build handler code for this user
                local handlerCode = setupUserProcessHandlers(processId, userAddress)

                -- Send with ReloadHandlers Action (dev tool - visible output expected)
                Send({
                   Target = processId,
                   Action = "ReloadHandlers",
                   Data = handlerCode
                })

                count = count + 1
            end
        end
        print("✅ MASTER: Reloaded " .. count .. " child processes")
        return
    end

    -- Find user for specific process
    local userAddress = nil
    for addr, userInfo in pairs(UserProcessMap) do
        for _, procId in ipairs(userInfo.ownedProcesses) do
            if procId == targetProcessId then
                userAddress = addr
                break
            end
        end
        if userAddress then break end
    end

    if not userAddress then
        print("❌ MASTER: Process not found: " .. targetProcessId)
        return
    end

    print("🔄 MASTER: Reloading child: " .. targetProcessId .. " (user: " .. userAddress .. ")")

    -- Build handler code for this user
    local handlerCode = setupUserProcessHandlers(targetProcessId, userAddress)

    -- Send with ReloadHandlers Action (dev tool - visible output expected)
    Send({
       Target = targetProcessId,
       Action = "ReloadHandlers",
       Data = handlerCode
    })
    print("✅ MASTER: Child reloaded")
end

-- Handler: Login - Main entry point for users (STORY-021: Inline provision)
Handlers.add('Login', 'Login', function(msg)
    local userAddress = msg.From
    print("🔐 MASTER: Login request from: " .. userAddress)

    ensureUserStructure(userAddress)

    -- Check if user already has processes
    if #UserProcessMap[userAddress].ownedProcesses > 0 then
        -- Existing user - return their processes
        local userInfo = UserProcessMap[userAddress]
        local userProcessId = userInfo.ownedProcesses[1]  -- Primary process

        print("👤 MASTER: Returning existing user process")
        print("   • User Process ID: " .. userProcessId)
        print("   • Owned: " .. #userInfo.ownedProcesses .. " processes")
        print("   • Recipient: " .. #userInfo.recipientProcesses .. " processes")

        Send({
            Target = userAddress,
            userProcessId = userProcessId,
            ownedProcesses = userInfo.ownedProcesses,
            recipientProcesses = userInfo.recipientProcesses,
            BUILD_VERSION = userInfo.BUILD_VERSION,
            message = "Welcome back to HyperGram!"
        })

        print("✅ MASTER: Login response sent (existing user)")
        return
    end

    -- STORY-021: New user - inline provision path
    print("👤 MASTER: New user detected, creating provision materials...")

    local nonce = new_nonce()
    local cap = mk_cap(userAddress)
    local nonceHash = hash(nonce)

    -- Store provisioning state
    Members[userAddress] = {
        status = "provisioning",
        nonce = nonce,
        cap = cap,
        timestamp = os.time()
    }

    print("🔑 MASTER: Provision materials created for " .. userAddress)
    print("   • Nonce Hash: " .. nonceHash:sub(1, 16) .. "...")
    print("   • Cap Token: " .. cap)

    -- Return provision materials to frontend using Permaweb Portal pattern
    Send({
        Target = userAddress,
        provision = {
            nonceHash = nonceHash,
            capToken = cap
        }
    })

    print("✅ MASTER: Provision response sent to " .. userAddress)
end)

-- Handler: Process Spawned - Handle successful spawn events
Handlers.add('Spawned', 'Spawned', function(msg)
    local spawnedProcessId = msg.Process
    local userAddress = nil
    
    -- Find which user this spawn was for
    for addr, spawnInfo in pairs(UsersCurrentlySpawning) do
        if spawnInfo.status == "spawning" then
            userAddress = addr
            break
        end
    end
    
    if not userAddress then
        print("⚠️ MASTER: Received Spawned message but no user found in spawning state")
        return
    end
    
    print("✅ MASTER: Child process spawned: " .. spawnedProcessId .. " for user: " .. userAddress)

    -- Setup the child process with user handlers
    local handlerCode = setupUserProcessHandlers(spawnedProcessId, userAddress)

    -- Send the handler code to the child process with Eval Action (initial setup)
    Send({
        Target = spawnedProcessId,
        Action = "Eval",
        Data = handlerCode
    })
    print("✅ MASTER: Child process " .. spawnedProcessId .. " initialized with handlers. Awaiting readiness response")

    -- Update spawning info with process ID (but don't complete yet - wait for ProcessReady)
    UsersCurrentlySpawning[userAddress].processId = spawnedProcessId
    UsersCurrentlySpawning[userAddress].status = "setting_up"
end)

-- Handler: Process Ready - STORY-021: Verify nonce and complete mapping
Handlers.add('ProcessReady', 'ProcessReady', function(msg)
    local childProcessId = msg.From

    -- Parse comma-separated Data field: "nonceHash,owner"
    local values = {}
    for value in (msg.Data or ""):gmatch("[^,]+") do
        table.insert(values, value:match("^%s*(.-)%s*$"))  -- trim whitespace
    end

    local nonceHash = values[1]
    local owner = values[2]

    print("🔐 MASTER: ProcessReady received from: " .. childProcessId)
    print("   • Nonce Hash: " .. tostring(nonceHash and nonceHash:sub(1, 16) .. "..." or "missing"))
    print("   • Owner: " .. tostring(owner))

    if not owner then
        print("❌ MASTER: ProcessReady missing owner in Data field")
        return
    end

    if not nonceHash then
        print("❌ MASTER: ProcessReady missing nonceHash in Data field")
        return
    end

    -- Verify nonce
    local rec = Members[owner]
    if not rec then
        print("❌ MASTER: No provisioning record found for owner: " .. owner)
        return
    end

    local expectedHash = hash(rec.nonce)
    if expectedHash ~= nonceHash then
        print("❌ MASTER: Nonce mismatch!")
        print("   • Expected: " .. expectedHash:sub(1, 16) .. "...")
        print("   • Received: " .. nonceHash:sub(1, 16) .. "...")
        return
    end

    print("✅ MASTER: Nonce verified successfully")

    -- Map owner → childProcessId
    ensureUserStructure(owner)
    table.insert(UserProcessMap[owner].ownedProcesses, childProcessId)

    -- Mark as ready
    Members[owner].status = "ready"
    Members[owner].processId = childProcessId

    print("✅ MASTER: User " .. owner .. " mapped to process " .. childProcessId)

    -- Setup the child process with full handlers
    print("⚙️ MASTER: Setting up handlers for child process...")
    local handlerCode = setupUserProcessHandlers(childProcessId, owner)

    -- Send the handler code to the child process with Eval Action
    Send({
        Target = childProcessId,
        Action = "Eval",
        Data = handlerCode
    })
    print("✅ MASTER: Eval sent to child process " .. childProcessId .. ". Awaiting ProcessEquipped confirmation")

    -- Update status - waiting for handlers to install
    Members[owner].status = "installing_handlers"
end)

-- Handler: Process Equipped - Child confirms handlers are installed
Handlers.add('ProcessEquipped', 'ProcessEquipped', function(msg)
    local childProcessId = msg.From

    -- Parse owner from Data (JSON format from handler code)
    local owner = nil
    if msg.Data and msg.Data ~= "" then
        local success, parsedData = pcall(json.decode, msg.Data)
        if success and parsedData.owner then
            owner = parsedData.owner
        end
    end

    -- Fallback: try comma-separated format for legacy compatibility
    if not owner and msg.Data then
        local values = {}
        for value in (msg.Data or ""):gmatch("[^,]+") do
            table.insert(values, value:match("^%s*(.-)%s*$"))
        end
        owner = values[2] or values[1]
    end

    print("🔐 MASTER: ProcessEquipped received from: " .. childProcessId)
    print("   • Owner: " .. tostring(owner))

    if not owner then
        print("❌ MASTER: ProcessEquipped missing owner in Data field")
        return
    end

    -- Mark as fully ready
    Members[owner].status = "complete"

    print("✅ MASTER: Child process " .. childProcessId .. " fully equipped with handlers")

    -- Send final confirmation to user
    Send({
        Target = owner,
        Data = json.encode({
            status = "ready",
            userProcessId = childProcessId,
            ownedProcesses = {childProcessId},
            recipientProcesses = UserProcessMap[owner].recipientProcesses,
            message = "Welcome to HyperGram! Your secure process is ready."
        })
    })

    print("📤 MASTER: Final confirmation sent to user " .. owner)
end)

-- Handler: Get User Process (utility for debugging)
Handlers.add('GetUserProcess', 'GetUserProcess', function(msg)
    local userAddress = msg.From
    ensureUserStructure(userAddress)
    local userInfo = UserProcessMap[userAddress]
    
    if #userInfo.ownedProcesses > 0 or #userInfo.recipientProcesses > 0 then
        Send({
            Target = msg.From,
            Data = json.encode({
                status = "success",
                ownedProcesses = userInfo.ownedProcesses,
                recipientProcesses = userInfo.recipientProcesses,
                userAddress = userAddress
            })
        })
    else
        Send({
            Target = msg.From,
            Data = json.encode({
                status = "not_found",
                message = "No processes found for user",
                userAddress = userAddress
            })
        })
    end
end)

-- Handler: Get User Process Map (for polling child registration)
Handlers.add('GetUserProcessMap', 'GetUserProcessMap', function(msg)
    local targetUser = msg.Data

    local response = {}

    if targetUser and targetUser ~= "" then
        -- Return specific user's data
        ensureUserStructure(targetUser)
        local userInfo = UserProcessMap[targetUser]

        -- Check if user is still spawning
        local memberStatus = Members[targetUser]
        if memberStatus and memberStatus.status ~= "complete" and memberStatus.status ~= "ready" then
            response = {
                status = "awaiting_child_response",
                spawningStatus = memberStatus.status,
                userAddress = targetUser,
                message = "Child process still being set up"
            }
            print("📊 MASTER: User " .. targetUser .. " still spawning (status: " .. memberStatus.status .. ")")
        else
            response = {
                status = "ready",
                userAddress = targetUser,
                ownedProcesses = userInfo.ownedProcesses,
                recipientProcesses = userInfo.recipientProcesses,
                BUILD_VERSION = userInfo.BUILD_VERSION
            }
            print("📊 MASTER: User " .. targetUser .. " is ready with " .. #userInfo.ownedProcesses .. " owned processes")
        end
    else
        -- Return full map
        response = UserProcessMap
        print("📊 MASTER: Returning full UserProcessMap")
    end

    Send({
        Target = msg.From,
        Data = json.encode(response)
    })

    print("📊 MASTER: GetUserProcessMap response sent to " .. msg.From)
end)

-- Handler: Update Build Version from child process
Handlers.add('Update-Build', 'Update-Build', function(msg)
    local childProcessId = msg.From
    local newBuildVersion = msg.Tags["Build-Version"] or msg.Tags["build_version"]

    print("🔄 MASTER: Build version update request from process: " .. childProcessId)
    print("   • New Build Version: " .. tostring(newBuildVersion))

    if not newBuildVersion then
        print("❌ MASTER: Missing build version in update request")
        Send({
            Target = childProcessId,
            Data = json.encode({
                status = "error",
                message = "Missing build version"
            })
        })
        return
    end

    -- Find which user owns this process
    local ownerAddress = nil
    for userAddr, userInfo in pairs(UserProcessMap) do
        for _, processId in ipairs(userInfo.ownedProcesses) do
            if processId == childProcessId then
                ownerAddress = userAddr
                break
            end
        end
        if ownerAddress then break end
    end

    if not ownerAddress then
        print("❌ MASTER: Process not found in any user's owned processes: " .. childProcessId)
        Send({
            Target = childProcessId,
            Data = json.encode({
                status = "error",
                message = "Process not registered to any user"
            })
        })
        return
    end

    -- Update the build version for this user
    UserProcessMap[ownerAddress].BUILD_VERSION = newBuildVersion

    print("✅ MASTER: Updated build version for user " .. ownerAddress)
    print("   • Process: " .. childProcessId)
    print("   • New Version: " .. newBuildVersion)

    -- Send confirmation back to child process
    Send({
        Target = childProcessId,
        Data = json.encode({
            status = "success",
            message = "Build version updated successfully",
            buildVersion = newBuildVersion
        })
    })
end)

-- Handler: Chat Creation Notification from child processes
Handlers.add('NotifyChatCreated', 'NotifyChatCreated', function(msg)
    local chatId = msg.Tags["Chat-Id"] or msg.Tags["chat_id"]
    local participants = msg.Tags["Participants"] or msg.Tags["participants"]
    local childProcessId = msg.Tags["Process-Id"] or msg.Tags["process_id"]
    
    -- Get the creator address from the message Data, not msg.From (which is the process ID)
    local creatorAddress = nil
    if msg.Data then
        local success, chatData = pcall(json.decode, msg.Data)
        if success and chatData and chatData.creator then
            creatorAddress = chatData.creator
        end
    end
    
    -- Validation: Don't allow process IDs to register as users
    if not creatorAddress or creatorAddress == childProcessId then
        print("❌ MASTER: Invalid creator address - preventing process self-registration")
        return
    end
    
    print("📨 MASTER: Chat creation notification received")
    print("   • Chat ID: " .. tostring(chatId))
    print("   • Participants: " .. tostring(participants))
    print("   • Creator: " .. tostring(creatorAddress))
    print("   • Process: " .. tostring(childProcessId))
    
    if not participants or not childProcessId then
        print("❌ MASTER: Missing required fields for chat notification")
        return
    end
    
    -- Parse participants
    local participantList = {}
    for participant in participants:gmatch("[^,]+") do
        table.insert(participantList, participant:match("^%s*(.-)%s*$"))
    end
    
    -- Ensure creator has the process in their owned list (should already be there)
    ensureUserStructure(creatorAddress)
    local creatorHasProcess = false
    for _, processId in ipairs(UserProcessMap[creatorAddress].ownedProcesses) do
        if processId == childProcessId then
            creatorHasProcess = true
            break
        end
    end
    
    if not creatorHasProcess then
        table.insert(UserProcessMap[creatorAddress].ownedProcesses, childProcessId)
        print("📋 MASTER: Added process to creator's owned list")
    end
    
    -- Add recipient access for all other participants
    for _, participant in ipairs(participantList) do
        if participant ~= creatorAddress then
            local added = addRecipientAccess(participant, childProcessId)
            if added then
                print("✅ MASTER: Granted " .. participant .. " recipient access to process " .. childProcessId)
            end
        end
    end
    
    print("🔗 MASTER: Chat discovery updated for all participants")
end)

-- Handler: Master Process Info (for debugging)
Handlers.add('Info', 'Info', function(msg)
    local processCount = 0
    for _ in pairs(UserProcessMap) do
        processCount = processCount + 1
    end
    
    Send({
        Target = msg.From,
        Data = json.encode({
            type = "master_process",
            totalUsers = processCount,
            userProcessMap = UserProcessMap,
            BUILD_VERSION = BUILD_VERSION,
            MASTER_VERSION = MASTER_VERSION,
            USER_PROCESS_VERSION = USER_PROCESS_VERSION,
            FRONTEND_VERSION = FRONTEND_VERSION
        })
    })
    
    print("📊 MASTER: Info request served - " .. processCount .. " users registered")
end)

-- Initialize master process
print("🚀 HYPERGRAM MASTER PROCESS INITIALIZED")
print("⚡ Ultra-lightweight architecture for maximum scalability")
print("👥 Ready to manage user processes")
print("🔧 Available actions: Login, GetUserProcess, NotifyChatCreated, Info")
print("📊 Current registered users: " .. (function()
    local count = 0
    for _ in pairs(UserProcessMap) do
        count = count + 1
    end
    return count
end)())
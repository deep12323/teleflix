package com.teleflix.app

import android.content.Context
import android.util.Log
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.StateFlow
import org.drinkless.tdlib.TdApi
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

data class TelegramVideoMessage(
    val messageId: Long,
    val chatId: Long,
    val fileName: String,
    val fileId: Int,
    val fileSize: Long,
    val duration: Int,
    val mimeType: String,
    val caption: String,
    val thumbnailFileId: Int? = null
)

data class ForumTopicData(
    val topicId: Int,
    val displayName: String,
    val channelTitle: String,
    val thumbnailChatId: Long = 0L,
    val thumbnailMessageId: Long = 0L
)

data class SplitFileGroup(
    val baseName: String,
    val parts: List<TelegramVideoMessage>,  // ordered by part number
    val totalSize: Long
)

data class ZipFileEntry(
    val message: TelegramVideoMessage,
    val innerFileName: String  // will be discovered during streaming
)

data class TelegramChatInfo(
    val chatId: Long,
    val title: String,
    val username: String? = null,
    val photoFileId: Int? = null,
    val isChannel: Boolean = false,
    val isGroup: Boolean = false,
    val isPrivate: Boolean = false,
    val isBot: Boolean = false,
    val isArchived: Boolean = false,
    val unreadCount: Int = 0
)

object TelegramRepository {
    private const val TAG = "TelegramRepository"
    private val NUMERIC_EXT_REGEX = Regex("""^\d+$""")
    private val PART_EXT_REGEX = Regex(""".*\.part\d+$""")
    private val PRIOR_CONTAINER_EXT_REGEX = Regex("""\.(zip|mkv|mp4|avi|mov|wmv|ts|flv|rar|7z|tar|iso)$""", RegexOption.IGNORE_CASE)
    private val AUDIO_CHANNEL_KEYWORD_REGEX = Regex("""(?i)\b(dd|ddp|dts|dts-hd|ac3|aac|eac3|atmos|truehd|flac|audio|ch|channels)[\._\s-]*[0-9]$""")

    val groupPartsCache = java.util.concurrent.ConcurrentHashMap<String, List<TelegramVideoMessage>>()
    val groupCache = java.util.concurrent.ConcurrentHashMap<String, Pair<List<Pair<Long, Long>>, List<Long>>>()
    @Volatile private var cachedJoinedChats: List<TelegramChatInfo>? = null
    val cachedForumTopics = java.util.concurrent.ConcurrentHashMap<Long, List<ForumTopicData>>()
    val channelMediaCache = java.util.concurrent.ConcurrentHashMap<String, Pair<List<TelegramVideoMessage>, Long>>()

    fun clearCaches() {
        cachedJoinedChats = null
        cachedForumTopics.clear()
        channelMediaCache.clear()
    }

    fun invalidateChannelCache(channelUsernameOrId: String, chatId: Long? = null) {
        val clean = channelUsernameOrId.trim()
        val username = clean.removePrefix("@")
        channelMediaCache.keys.removeAll { key ->
            key.startsWith("$clean-") || 
            key.startsWith("$username-") || 
            (chatId != null && key.startsWith("$chatId-"))
        }
        if (chatId != null) {
            cachedForumTopics.remove(chatId)
        }
        clean.toLongOrNull()?.let { cachedForumTopics.remove(it) }
    }

    @Volatile private var appContext: Context? = null

    val authState: StateFlow<TelegramAuthState> = TelegramClient.authState

    fun sessionMarker(context: Context) = File(context.filesDir, "tdlib_session_ok")

    fun wipeTdlibFiles(context: Context) {
        sessionMarker(context).delete()
        File(context.filesDir, "tdlib").deleteRecursively()
        File(context.cacheDir, "tdlib_files").deleteRecursively()
        File(context.filesDir, "tdlib_files").deleteRecursively()
        TelegramClient.clearNativeLibraryCache(context)
        Log.d(TAG, "TDLib database and native library wiped")
    }

    fun initialize(context: Context) {
        appContext = context.applicationContext
        TelegramStreamingProxy.prefetchSizeMb = getBufferSizeMb(context)
        TelegramStreamingProxy.start()
        
        // Only wipe old media cache on startup if the user explicitly chose "No Cache" (limit <= 0)
        if (getCacheLimitMb(context) <= 0L) {
            clearCache(context, clearPosters = false)
        }

        TelegramClient.initialize(context)
    }

    fun getContext(context: Context? = null): Context {
        if (appContext == null && context != null) {
            appContext = context.applicationContext
        }
        return appContext ?: throw IllegalStateException("TelegramRepository is not initialized with context")
    }

    fun isAuthenticated(): Boolean {
        return TelegramClient.authState.value is TelegramAuthState.Ready
    }

    suspend fun waitUntilAuthenticated(): Boolean {
        var elapsed = 0L
        val timeoutMs = 3000L
        while (elapsed < timeoutMs) {
            val state = TelegramClient.authState.value
            if (state is TelegramAuthState.Ready) return true
            if (state is TelegramAuthState.WaitPhone || state is TelegramAuthState.WaitCode || state is TelegramAuthState.WaitPassword) return false
            kotlinx.coroutines.delay(100)
            elapsed += 100
        }
        return false
    }

    fun startAuth(context: Context) = TelegramClient.initialize(context)
    fun requestQrCode() = TelegramClient.requestQrCode()
    fun submitPhone(phone: String) = TelegramClient.submitPhone(phone)
    fun submitCode(code: String) = TelegramClient.submitCode(code)
    fun submitPassword(password: String) = TelegramClient.submitPassword(password)

    fun disconnect(context: Context) {
        TelegramClient.reset()
        wipeTdlibFiles(context)
    }

    private fun getFolderSize(file: File?): Long {
        if (file == null || !file.exists()) return 0L
        if (file.isFile) return file.length()
        return file.walkBottomUp().filter { it.isFile }.sumOf { it.length() }
    }

    private fun clearFolder(dir: File?, preserveDb: Boolean = false, preservePosters: Boolean = true) {
        if (dir == null || !dir.exists()) return
        if (!dir.isDirectory) {
            dir.delete()
            return
        }
        dir.walkBottomUp().forEach { file ->
            if (file != dir) {
                val name = file.name.lowercase()
                val path = file.absolutePath.lowercase()
                val parentName = file.parentFile?.name?.lowercase() ?: ""

                if (preserveDb && (name.contains("binlog") || name.contains("sqlite") || parentName.contains("db"))) {
                    return@forEach
                }
                if (preservePosters && (path.contains("image_manager_disk_cache") || path.contains("glide") || name.contains("poster"))) {
                    return@forEach
                }
                file.delete()
            }
        }
    }

    data class StorageBreakdown(
        val cacheBytes: Long,
        val tdlibDbBytes: Long,
        val tdlibMediaBytes: Long,
        val appDataBytes: Long
    )

    suspend fun getStorageBreakdown(context: Context): StorageBreakdown = withContext(Dispatchers.IO) {
        val cacheBytes = getFolderSize(context.cacheDir) + getFolderSize(context.externalCacheDir)
        val tdlibFilesCache = getFolderSize(File(context.cacheDir, "tdlib_files"))
        val legacyTdlibFiles = getFolderSize(File(context.filesDir, "tdlib_files"))
        val tdlibDbBytes = getFolderSize(File(context.filesDir, "tdlib"))
        val appDataBytes = getFolderSize(context.filesDir)
        StorageBreakdown(
            cacheBytes = cacheBytes + legacyTdlibFiles,
            tdlibDbBytes = tdlibDbBytes,
            tdlibMediaBytes = tdlibFilesCache + legacyTdlibFiles,
            appDataBytes = appDataBytes
        )
    }

    suspend fun getCacheSize(context: Context): Long = withContext(Dispatchers.IO) {
        try {
            // Report actual on-disk cache size (matches Android Storage -> Cache),
            // without double-counting cacheDir/tdlib_files or adding TDLib's database/stale stats.
            getStorageBreakdown(context).cacheBytes
        } catch (e: Exception) {
            0L
        }
    }

    fun clearCache(context: Context, clearPosters: Boolean = false) {
        try {
            TelegramClient.clearMediaCache(context)
        } catch (_: Exception) {}

        try {
            clearFolder(context.cacheDir, preserveDb = true, preservePosters = !clearPosters)
            clearFolder(context.externalCacheDir, preserveDb = true, preservePosters = !clearPosters)
            clearFolder(File(context.filesDir, "tdlib_files"), preserveDb = true, preservePosters = !clearPosters)
        } catch (_: Exception) {}
    }

    suspend fun getChatId(identifier: String): Long? {
        var clean = identifier.trim()
        if (clean.isEmpty()) return null
        if (clean.startsWith("@-") || (clean.startsWith("@") && clean.substring(1).toLongOrNull() != null)) {
            clean = clean.removePrefix("@")
        }

        clean.toLongOrNull()?.let { numericId ->
            try {
                val chat = TelegramClient.sendRequest(TdApi.GetChat(numericId)) as? TdApi.Chat
                if (chat != null) return numericId
            } catch (e: Exception) {
                if (clean.startsWith("-100")) {
                    val botId = clean.removePrefix("-100").toLongOrNull()
                    if (botId != null) {
                        try {
                            val botChat = TelegramClient.sendRequest(TdApi.GetChat(botId)) as? TdApi.Chat
                            if (botChat != null) return botId
                        } catch (_: Exception) {}
                    }
                }
                // Try loading archive chats in case they haven't been loaded yet
                try {
                    TelegramClient.sendRequest(TdApi.LoadChats(TdApi.ChatListArchive(), 100))
                } catch (_: Exception) {}
                try {
                    TelegramClient.sendRequest(TdApi.GetChat(numericId))
                } catch (_: Exception) {}
            }
            return numericId
        }

        val username = clean.removePrefix("@")
        // Try public search first (works for public channels)
        try {
            val chat = TelegramClient.sendRequest(TdApi.SearchPublicChat(username)) as? TdApi.Chat
            if (chat != null) return chat.id
        } catch (e: Exception) {
            Log.w(TAG, "SearchPublicChat failed for $username: ${e.message}")
        }

        // Fallback 1: search among all chats the user has joined on server
        try {
            val chats = TelegramClient.sendRequest(TdApi.SearchChatsOnServer(username, null, 5)) as? TdApi.Chats
            if (chats != null && chats.chatIds.isNotEmpty()) {
                return chats.chatIds.first()
            }
        } catch (e: Exception) {
            Log.w(TAG, "SearchChatsOnServer failed for $username: ${e.message}")
        }

        // Fallback 2: search locally known chats
        try {
            val chats = TelegramClient.sendRequest(TdApi.SearchChats(username, null, 5)) as? TdApi.Chats
            if (chats != null && chats.chatIds.isNotEmpty()) {
                return chats.chatIds.first()
            }
        } catch (_: Exception) {}

        // Fallback 3: global public search
        try {
            val chats = TelegramClient.sendRequest(TdApi.SearchPublicChats(username, null)) as? TdApi.Chats
            if (chats != null && chats.chatIds.isNotEmpty()) {
                return chats.chatIds.first()
            }
        } catch (_: Exception) {}

        return null
    }

    private suspend fun fetchChatDetails(id: Long, isArchived: Boolean): TelegramChatInfo? {
        val chat = (try {
            TelegramClient.sendRequest(TdApi.GetChat(id))
        } catch (_: Exception) { null }) as? TdApi.Chat ?: return null

        var isChannel = false
        var isGroup = false
        var isPrivate = false
        var isBot = false
        var chatUsername: String? = null

        when (val t = chat.type) {
            is TdApi.ChatTypeSupergroup -> {
                if (t.isChannel) isChannel = true else isGroup = true
                try {
                    val supergroup = TelegramClient.sendRequest(TdApi.GetSupergroup(t.supergroupId)) as? TdApi.Supergroup
                    if (supergroup != null) {
                        chatUsername = supergroup.usernames?.activeUsernames?.firstOrNull() ?: supergroup.usernames?.editableUsername
                    }
                } catch (_: Exception) {}
            }
            is TdApi.ChatTypeBasicGroup -> isGroup = true
            is TdApi.ChatTypePrivate -> {
                isPrivate = true
                try {
                    val user = TelegramClient.sendRequest(TdApi.GetUser(t.userId)) as? TdApi.User
                    if (user != null) {
                        if (user.type is TdApi.UserTypeBot) isBot = true
                        chatUsername = user.usernames?.activeUsernames?.firstOrNull() ?: user.usernames?.editableUsername
                    }
                } catch (_: Exception) {}
            }
            is TdApi.ChatTypeSecret -> isPrivate = true
        }

        val photoFileId = chat.photo?.small?.id
        if (photoFileId != null && photoFileId > 0) {
            val photoSize = chat.photo?.small?.expectedSize?.toLong() ?: (100 * 1024L)
            runCatching {
                TelegramClient.sendRequest(TdApi.DownloadFile().also { req ->
                    req.fileId = photoFileId
                    req.priority = 1
                    req.offset = 0
                    req.limit = if (photoSize in 1..2_097_152L) photoSize else 100 * 1024L
                    req.synchronous = false
                })
            }
        }

        return TelegramChatInfo(
            chatId = chat.id,
            title = chat.title,
            username = chatUsername,
            photoFileId = photoFileId,
            isChannel = isChannel,
            isGroup = isGroup,
            isPrivate = isPrivate,
            isBot = isBot,
            isArchived = isArchived,
            unreadCount = chat.unreadCount
        )
    }

    private const val CHATS_CACHE_PREFS = "teleflix_joined_chats_cache"
    private const val KEY_CHATS_JSON = "cached_chats_json"

    fun getCachedJoinedChatsInfo(context: Context? = null): List<TelegramChatInfo> {
        val memCached = cachedJoinedChats
        if (!memCached.isNullOrEmpty()) {
            return memCached
        }
        val ctx = try { getContext(context) } catch (_: Exception) { null } ?: return emptyList()
        val prefs = ctx.getSharedPreferences(CHATS_CACHE_PREFS, Context.MODE_PRIVATE)
        val jsonStr = prefs.getString(KEY_CHATS_JSON, null) ?: return emptyList()
        return try {
            val array = JSONArray(jsonStr)
            val list = mutableListOf<TelegramChatInfo>()
            for (i in 0 until array.length()) {
                val obj = array.getJSONObject(i)
                list.add(
                    TelegramChatInfo(
                        chatId = obj.getLong("chatId"),
                        title = obj.getString("title"),
                        username = if (obj.has("username") && !obj.isNull("username")) obj.getString("username") else null,
                        photoFileId = if (obj.has("photoFileId") && !obj.isNull("photoFileId")) obj.getInt("photoFileId") else null,
                        isChannel = obj.optBoolean("isChannel", false),
                        isGroup = obj.optBoolean("isGroup", false),
                        isPrivate = obj.optBoolean("isPrivate", false),
                        isBot = obj.optBoolean("isBot", false),
                        isArchived = obj.optBoolean("isArchived", false),
                        unreadCount = obj.optInt("unreadCount", 0)
                    )
                )
            }
            cachedJoinedChats = list
            list
        } catch (_: Exception) {
            emptyList()
        }
    }

    private fun saveJoinedChatsCache(list: List<TelegramChatInfo>, context: Context? = null) {
        val ctx = try { getContext(context) } catch (_: Exception) { null } ?: return
        val prefs = ctx.getSharedPreferences(CHATS_CACHE_PREFS, Context.MODE_PRIVATE)
        try {
            val array = JSONArray()
            for (chat in list) {
                val obj = JSONObject().apply {
                    put("chatId", chat.chatId)
                    put("title", chat.title)
                    put("username", chat.username)
                    put("photoFileId", chat.photoFileId)
                    put("isChannel", chat.isChannel)
                    put("isGroup", chat.isGroup)
                    put("isPrivate", chat.isPrivate)
                    put("isBot", chat.isBot)
                    put("isArchived", chat.isArchived)
                    put("unreadCount", chat.unreadCount)
                }
                array.put(obj)
            }
            prefs.edit().putString(KEY_CHATS_JSON, array.toString()).apply()
        } catch (_: Exception) {}
    }

    suspend fun getJoinedChatsInfo(forceRefresh: Boolean = false): List<TelegramChatInfo> = coroutineScope {
        if (!forceRefresh) {
            val cached = getCachedJoinedChatsInfo()
            if (cached.isNotEmpty()) return@coroutineScope cached
        }

        val list = java.util.Collections.synchronizedList(mutableListOf<TelegramChatInfo>())
        val seen = java.util.Collections.synchronizedSet(mutableSetOf<Long>())

        val chatLists = listOf(
            Pair(TdApi.ChatListArchive(), true),
            Pair(TdApi.ChatListMain(), false)
        )

        val listTasks = chatLists.map { listPair ->
            async(Dispatchers.IO) {
                val chatList = listPair.first
                val isArchived = listPair.second

                // Recursively load up to 1000 chats from each chat list
                for (batch in 0 until 10) {
                    try {
                        val loadRes = TelegramClient.sendRequest(TdApi.LoadChats(chatList, 100))
                        if (loadRes is TdApi.Error) {
                            break
                        }
                    } catch (_: Exception) {
                        break
                    }
                }

                val chatsObj = (try {
                    TelegramClient.sendRequest(TdApi.GetChats(chatList, 1000))
                } catch (_: Exception) { null }) as? TdApi.Chats

                if (chatsObj != null) {
                    val unvisitedIds = chatsObj.chatIds.filter { seen.add(it) }
                    val tasks = unvisitedIds.map { id ->
                        async(Dispatchers.IO) {
                            fetchChatDetails(id, isArchived)
                        }
                    }
                    tasks.awaitAll().filterNotNull()
                } else emptyList()
            }
        }
        val subLists = listTasks.awaitAll()
        subLists.forEach { list.addAll(it) }

        val resultList = list.toList()
        if (resultList.isNotEmpty()) {
            cachedJoinedChats = resultList
            saveJoinedChatsCache(resultList)
        }
        return@coroutineScope resultList
    }

    suspend fun searchChatsAndChannels(query: String): List<TelegramChatInfo> = coroutineScope {
        val q = query.trim()
        if (q.isEmpty()) return@coroutineScope emptyList()
        val cleanUser = q.removePrefix("@").trim()

        val foundChatIds = java.util.Collections.synchronizedSet(mutableSetOf<Long>())

        // 1. Search locally known / cached chats
        val localJob = async(Dispatchers.IO) {
            try {
                val localRes = TelegramClient.sendRequest(TdApi.SearchChats(q, null, 50)) as? TdApi.Chats
                localRes?.chatIds?.forEach { foundChatIds.add(it) }
            } catch (_: Exception) {}
        }

        // 2. Search on server among joined chats
        val serverJob = async(Dispatchers.IO) {
            try {
                val serverRes = TelegramClient.sendRequest(TdApi.SearchChatsOnServer(q, null, 50)) as? TdApi.Chats
                serverRes?.chatIds?.forEach { foundChatIds.add(it) }
            } catch (_: Exception) {}
        }

        // 3. Search public channels & supergroups globally
        val publicJob = async(Dispatchers.IO) {
            try {
                val pubRes = TelegramClient.sendRequest(TdApi.SearchPublicChats(q, null)) as? TdApi.Chats
                pubRes?.chatIds?.forEach { foundChatIds.add(it) }
            } catch (_: Exception) {}
        }

        // 4. Exact public username lookup if applicable
        val exactPublicJob = async(Dispatchers.IO) {
            if (cleanUser.isNotEmpty() && !cleanUser.contains(" ")) {
                try {
                    val pubChat = TelegramClient.sendRequest(TdApi.SearchPublicChat(cleanUser)) as? TdApi.Chat
                    if (pubChat != null) {
                        foundChatIds.add(pubChat.id)
                    }
                } catch (_: Exception) {}
            }
        }

        // 5. Numeric chat ID lookup if user typed an ID
        val numericJob = async(Dispatchers.IO) {
            cleanUser.toLongOrNull()?.let { numId ->
                try {
                    val directChat = TelegramClient.sendRequest(TdApi.GetChat(numId)) as? TdApi.Chat
                    if (directChat != null) {
                        foundChatIds.add(directChat.id)
                    }
                } catch (_: Exception) {
                    if (!q.startsWith("-100")) {
                        val prefixed = "-100$cleanUser".toLongOrNull()
                        if (prefixed != null) {
                            try {
                                val directChat2 = TelegramClient.sendRequest(TdApi.GetChat(prefixed)) as? TdApi.Chat
                                if (directChat2 != null) {
                                    foundChatIds.add(directChat2.id)
                                }
                            } catch (_: Exception) {}
                        }
                    }
                }
            }
        }

        awaitAll(localJob, serverJob, publicJob, exactPublicJob, numericJob)

        val detailsTasks = foundChatIds.map { id ->
            async(Dispatchers.IO) {
                fetchChatDetails(id, isArchived = false)
            }
        }
        return@coroutineScope detailsTasks.awaitAll().filterNotNull()
    }

    private const val TITLE_CACHE_PREFS = "teleflix_channel_titles"
    private const val PHOTO_CACHE_PREFS = "teleflix_channel_photos"

    fun getCachedChatPhotoFileId(chatId: Long, context: Context? = null): Int? {
        val ctx = try { getContext(context) } catch (_: Exception) { null } ?: return null
        val prefs = ctx.getSharedPreferences(PHOTO_CACHE_PREFS, Context.MODE_PRIVATE)
        val cached = prefs.getInt(chatId.toString(), -1)
        return if (cached > 0) cached else null
    }

    suspend fun getChatPhotoFileId(chatId: Long): Int? {
        val ctx = try { getContext() } catch (_: Exception) { null } ?: return null
        val prefs = ctx.getSharedPreferences(PHOTO_CACHE_PREFS, Context.MODE_PRIVATE)
        val cachedPhotoId = prefs.getInt(chatId.toString(), -1)

        return try {
            val chat = TelegramClient.sendRequest(TdApi.GetChat(chatId)) as? TdApi.Chat
            val photoFileId = chat?.photo?.small?.id
            if (photoFileId != null && photoFileId > 0) {
                prefs.edit().putInt(chatId.toString(), photoFileId).apply()
                runCatching {
                    TelegramClient.sendRequest(TdApi.DownloadFile().also { req ->
                        req.fileId = photoFileId
                        req.priority = 1
                        req.offset = 0
                        req.limit = 0
                        req.synchronous = false
                    })
                }
                photoFileId
            } else if (cachedPhotoId > 0) {
                cachedPhotoId
            } else null
        } catch (_: Exception) {
            if (cachedPhotoId > 0) cachedPhotoId else null
        }
    }

    fun getCachedChannelTitle(identifier: String, context: Context? = null): String {
        val clean = identifier.trim()
        if (clean.isEmpty()) return "Telegram Channel"
        val isNumeric = clean.startsWith("-") || clean.toLongOrNull() != null
        val ctx = try { getContext(context) } catch (_: Exception) { null } ?: return if (isNumeric) "Telegram Channel" else clean
        val prefs = ctx.getSharedPreferences(TITLE_CACHE_PREFS, Context.MODE_PRIVATE)
        val cachedTitle = prefs.getString(clean, null)
        if (cachedTitle != null && cachedTitle.isNotBlank() && cachedTitle != "Telegram Channel" && cachedTitle.toLongOrNull() == null) {
            return cachedTitle
        }
        val numericId = clean.toLongOrNull()
        if (numericId != null) {
            val cachedByChatId = prefs.getString(numericId.toString(), null)
            if (cachedByChatId != null && cachedByChatId.isNotBlank() && cachedByChatId != "Telegram Channel") {
                return cachedByChatId
            }
        }
        return if (isNumeric) "Telegram Channel" else clean
    }

    suspend fun getChannelTitle(identifier: String): String {
        val clean = identifier.trim()
        if (clean.isEmpty()) return "Telegram Channel"
        val isNumeric = clean.startsWith("-") || clean.toLongOrNull() != null
        val context = try { getContext() } catch (_: Exception) { return if (isNumeric) "Telegram Channel" else clean }
        val prefs = context.getSharedPreferences(TITLE_CACHE_PREFS, Context.MODE_PRIVATE)
        val cachedTitle = prefs.getString(clean, null)

        val fallback = if (cachedTitle != null && cachedTitle.isNotBlank() && cachedTitle != "Telegram Channel" && cachedTitle.toLongOrNull() == null) {
            cachedTitle
        } else if (isNumeric) {
            "Telegram Channel"
        } else {
            clean
        }

        val chatId = getChatId(clean) ?: return fallback
        val cachedByChatId = prefs.getString(chatId.toString(), null)
        val bestFallback = if (fallback != "Telegram Channel") fallback else (cachedByChatId ?: fallback)

        return try {
            val chat = TelegramClient.sendRequest(TdApi.GetChat(chatId)) as? TdApi.Chat
            if (chat != null && chat.title.isNotBlank() && chat.title.toLongOrNull() == null) {
                prefs.edit().putString(clean, chat.title).putString(chatId.toString(), chat.title).apply()
                chat.title
            } else {
                bestFallback
            }
        } catch (_: Exception) {
            bestFallback
        }
    }

    suspend fun getChannelVideos(identifier: String, page: Int, limit: Int = 50): Pair<String, List<TelegramVideoMessage>>? = coroutineScope {
        val chatId = getChatId(identifier) ?: return@coroutineScope null

        var title = identifier
        try {
            val chat = TelegramClient.sendRequest(TdApi.GetChat(chatId)) as? TdApi.Chat
            if (chat != null) title = chat.title
        } catch (e: Exception) {
            Log.w(TAG, "Failed to load title for channel $identifier: ${e.message}")
        }
        
        val results = java.util.Collections.synchronizedList(mutableListOf<TelegramVideoMessage>())
        val seen = java.util.Collections.synchronizedSet(mutableSetOf<Pair<String, Long>>())

        val prefs = TelegramRepository.getContext().getSharedPreferences("telegram_pagination", android.content.Context.MODE_PRIVATE)
        if (page == 1) {
            // Clear old cursors
            prefs.edit().apply {
                prefs.all.keys.filter { it.startsWith("${chatId}_") }.forEach { remove(it) }
            }.apply()
        }

        var currentDocCursor = if (page == 1) 0L else prefs.getLong("${chatId}_doc_page_$page", 0L)
        var currentVidCursor = if (page == 1) 0L else prefs.getLong("${chatId}_vid_page_$page", 0L)
        var currentAudCursor = if (page == 1) 0L else prefs.getLong("${chatId}_aud_page_$page", 0L)

        // Only fetch if cursor is not -1 (which we'll use to indicate end of stream)
        var fetchDoc = currentDocCursor != -1L
        var fetchVid = currentVidCursor != -1L
        var fetchAud = currentAudCursor != -1L

        while (results.isEmpty() && (fetchDoc || fetchVid || fetchAud)) {
            val docDeferred = if (fetchDoc) async(Dispatchers.IO) {
                try {
                    TelegramClient.sendRequest(TdApi.SearchChatMessages().also { req ->
                        req.chatId = chatId
                        req.query = ""
                        req.senderId = null
                        req.fromMessageId = currentDocCursor
                        req.offset = 0
                        req.limit = limit
                        req.filter = TdApi.SearchMessagesFilterDocument()
                        req.topicId = null
                    }) as? TdApi.FoundChatMessages
                } catch (e: Exception) {
                    Log.e(TAG, "Search document messages failed: ${e.message}")
                    null
                }
            } else null

            val vidDeferred = if (fetchVid) async(Dispatchers.IO) {
                try {
                    TelegramClient.sendRequest(TdApi.SearchChatMessages().also { req ->
                        req.chatId = chatId
                        req.query = ""
                        req.senderId = null
                        req.fromMessageId = currentVidCursor
                        req.offset = 0
                        req.limit = limit
                        req.filter = TdApi.SearchMessagesFilterVideo()
                        req.topicId = null
                    }) as? TdApi.FoundChatMessages
                } catch (e: Exception) {
                    Log.e(TAG, "Search video messages failed: ${e.message}")
                    null
                }
            } else null

            val audDeferred = if (fetchAud) async(Dispatchers.IO) {
                try {
                    TelegramClient.sendRequest(TdApi.SearchChatMessages().also { req ->
                        req.chatId = chatId
                        req.query = ""
                        req.senderId = null
                        req.fromMessageId = currentAudCursor
                        req.offset = 0
                        req.limit = limit
                        req.filter = TdApi.SearchMessagesFilterAudio()
                        req.topicId = null
                    }) as? TdApi.FoundChatMessages
                } catch (e: Exception) {
                    Log.e(TAG, "Search audio messages failed: ${e.message}")
                    null
                }
            } else null

            val docFound = docDeferred?.await()
            if (docFound != null) {
                currentDocCursor = if (docFound.nextFromMessageId == 0L) -1L else docFound.nextFromMessageId
                prefs.edit().putLong("${chatId}_doc_page_${page + 1}", currentDocCursor).apply()
                fetchDoc = currentDocCursor != -1L
                for (msg in docFound.messages) extractMediaMessage(msg, seen, results)
            } else if (fetchDoc) {
                fetchDoc = false
            }

            val vidFound = vidDeferred?.await()
            if (vidFound != null) {
                currentVidCursor = if (vidFound.nextFromMessageId == 0L) -1L else vidFound.nextFromMessageId
                prefs.edit().putLong("${chatId}_vid_page_${page + 1}", currentVidCursor).apply()
                fetchVid = currentVidCursor != -1L
                for (msg in vidFound.messages) extractMediaMessage(msg, seen, results)
            } else if (fetchVid) {
                fetchVid = false
            }

            val audFound = audDeferred?.await()
            if (audFound != null) {
                currentAudCursor = if (audFound.nextFromMessageId == 0L) -1L else audFound.nextFromMessageId
                prefs.edit().putLong("${chatId}_aud_page_${page + 1}", currentAudCursor).apply()
                fetchAud = currentAudCursor != -1L
                for (msg in audFound.messages) extractMediaMessage(msg, seen, results)
            } else if (fetchAud) {
                fetchAud = false
            }
        }

        results.sortByDescending { it.messageId }

        return@coroutineScope title to results
    }

    suspend fun isForumChannel(chatId: Long): Boolean {
        return try {
            val chat = TelegramClient.sendRequest(TdApi.GetChat(chatId)) as? TdApi.Chat ?: return false
            val supergroupType = chat.type as? TdApi.ChatTypeSupergroup ?: return false
            val supergroup = TelegramClient.sendRequest(TdApi.GetSupergroup(supergroupType.supergroupId)) as? TdApi.Supergroup
            supergroup?.isForum == true
        } catch (e: Exception) {
            Log.w(TAG, "Failed to check if forum: ${e.message}")
            false
        }
    }

    suspend fun getForumTopics(chatId: Long, forceRefresh: Boolean = false): List<ForumTopicData> = coroutineScope {
        if (!forceRefresh && cachedForumTopics.containsKey(chatId)) {
            return@coroutineScope cachedForumTopics[chatId] ?: emptyList()
        }

        val results = mutableListOf<ForumTopicData>()
        var channelTitle = ""
        try {
            val chat = TelegramClient.sendRequest(TdApi.GetChat(chatId)) as? TdApi.Chat
            if (chat != null) channelTitle = chat.title
        } catch (e: Exception) {}

        try {
            var offsetDate = 0
            var offsetMessageId = 0L
            var offsetTopicId = 0
            var hasMore = true

            while (hasMore) {
                val topicsResult = TelegramClient.sendRequest(TdApi.GetForumTopics(
                    chatId, "", offsetDate, offsetMessageId, offsetTopicId, 100
                )) as? TdApi.ForumTopics ?: break

                for (topic in topicsResult.topics) {
                    val info = topic.info
                    if (info.isHidden) continue

                    val emoji = getTopicEmoji(info)
                    val displayName = if (emoji.isNotEmpty()) "$emoji ${info.name}" else info.name
                    results.add(ForumTopicData(
                        topicId = info.forumTopicId,
                        displayName = displayName,
                        channelTitle = channelTitle
                    ))
                }

                if (topicsResult.topics.size < 100 || topicsResult.nextOffsetDate == 0) {
                    hasMore = false
                } else {
                    offsetDate = topicsResult.nextOffsetDate
                    offsetMessageId = topicsResult.nextOffsetMessageId
                    offsetTopicId = topicsResult.nextOffsetForumTopicId
                }
            }
        } catch (e: Exception) {
            Log.e(TAG, "Failed to get forum topics: ${e.message}")
        }

        // Fetch thumbnails in parallel for each topic
        val updatedResults = results.map { topicData ->
            async(Dispatchers.IO) {
                var thumbChatId = 0L
                var thumbMsgId = 0L
                val topicFilter = TdApi.MessageTopicForum(topicData.topicId)
                for (filter in listOf(TdApi.SearchMessagesFilterVideo(), TdApi.SearchMessagesFilterDocument(), TdApi.SearchMessagesFilterAudio())) {
                    try {
                        val searchResult = TelegramClient.sendRequest(TdApi.SearchChatMessages().also { req ->
                            req.chatId = chatId
                            req.topicId = topicFilter
                            req.query = ""
                            req.senderId = null
                            req.fromMessageId = 0
                            req.offset = 0
                            req.limit = 1
                            req.filter = filter
                        })
                        val found = (searchResult as? TdApi.FoundChatMessages)
                        if (found != null && found.messages.isNotEmpty()) {
                            thumbChatId = chatId
                            thumbMsgId = found.messages[0].id
                            break
                        }
                    } catch (_: Exception) {}
                }
                topicData.copy(thumbnailChatId = thumbChatId, thumbnailMessageId = thumbMsgId)
            }
        }.awaitAll()

        if (updatedResults.isNotEmpty()) {
            cachedForumTopics[chatId] = updatedResults
        }
        return@coroutineScope updatedResults
    }

    private fun getTopicEmoji(info: TdApi.ForumTopicInfo): String {
        if (info.isGeneral) return "📋"
        val icon = info.icon ?: return ""
        if (icon.customEmojiId != 0L) {
            // We can't easily render custom emojis in text, use a colored circle as fallback
            return getColorEmoji(icon.color)
        }
        return getColorEmoji(icon.color)
    }

    private fun getColorEmoji(color: Int): String {
        // Map TDLib topic icon colors to circle emojis
        return when (color) {
            0x6FB9F0 -> "🔵"
            0xFFD67E -> "🟡"
            0xCB86DB -> "🟣"
            0x8EEE98 -> "🟢"
            0xFF93B2 -> "🩷"
            0xFB6F5F -> "🔴"
            else -> "📁"
        }
    }

    suspend fun getTopicVideos(chatId: Long, topicId: Int, page: Int, limit: Int = 50): List<TelegramVideoMessage> {
        val results = mutableListOf<TelegramVideoMessage>()
        val seen = mutableSetOf<Pair<String, Long>>()

        val prefs = getContext().getSharedPreferences("telegram_pagination", android.content.Context.MODE_PRIVATE)
        if (page == 1) {
            // Clear old cursors for this topic
            prefs.edit().apply {
                prefs.all.keys.filter { it.startsWith("${chatId}_topic${topicId}_") }.forEach { remove(it) }
            }.apply()
        }

        var currentDocCursor = if (page == 1) 0L else prefs.getLong("${chatId}_topic${topicId}_doc_page_$page", 0L)
        var currentVidCursor = if (page == 1) 0L else prefs.getLong("${chatId}_topic${topicId}_vid_page_$page", 0L)
        var currentAudCursor = if (page == 1) 0L else prefs.getLong("${chatId}_topic${topicId}_aud_page_$page", 0L)

        var fetchDoc = currentDocCursor != -1L
        var fetchVid = currentVidCursor != -1L
        var fetchAud = currentAudCursor != -1L

        if (!fetchDoc && !fetchVid && !fetchAud && page > 1) return results // Reached end of history for all filters

        val topicFilter = TdApi.MessageTopicForum(topicId)

        // Use dedicated Video and Document filters so TDLib only returns matching messages
        while (results.isEmpty() && (fetchDoc || fetchVid || fetchAud)) {
            if (fetchDoc) {
                try {
                    val searchResult = TelegramClient.sendRequest(TdApi.SearchChatMessages().also { req ->
                        req.chatId = chatId
                        req.topicId = topicFilter
                        req.query = ""
                        req.senderId = null
                        req.fromMessageId = currentDocCursor
                        req.offset = 0
                        req.limit = limit
                        req.filter = TdApi.SearchMessagesFilterDocument()
                    })

                    val found = (searchResult as? TdApi.FoundChatMessages)
                    if (found != null) {
                        currentDocCursor = if (found.nextFromMessageId == 0L) -1L else found.nextFromMessageId
                        fetchDoc = currentDocCursor != -1L
                        for (msg in found.messages) extractMediaMessage(msg, seen, results)
                    } else {
                        fetchDoc = false
                        currentDocCursor = -1L
                    }
                } catch (e: Exception) {
                    Log.e(TAG, "SearchChatMessages doc filter failed for topic $topicId: ${e.message}")
                    fetchDoc = false
                    currentDocCursor = -1L
                }
            }

            if (fetchVid) {
                try {
                    val searchResult = TelegramClient.sendRequest(TdApi.SearchChatMessages().also { req ->
                        req.chatId = chatId
                        req.topicId = topicFilter
                        req.query = ""
                        req.senderId = null
                        req.fromMessageId = currentVidCursor
                        req.offset = 0
                        req.limit = limit
                        req.filter = TdApi.SearchMessagesFilterVideo()
                    })

                    val found = (searchResult as? TdApi.FoundChatMessages)
                    if (found != null) {
                        currentVidCursor = if (found.nextFromMessageId == 0L) -1L else found.nextFromMessageId
                        fetchVid = currentVidCursor != -1L
                        for (msg in found.messages) extractMediaMessage(msg, seen, results)
                    } else {
                        fetchVid = false
                        currentVidCursor = -1L
                    }
                } catch (e: Exception) {
                    Log.e(TAG, "SearchChatMessages vid filter failed for topic $topicId: ${e.message}")
                    fetchVid = false
                    currentVidCursor = -1L
                }
            }
            if (fetchAud) {
                try {
                    val searchResult = TelegramClient.sendRequest(TdApi.SearchChatMessages().also { req ->
                        req.chatId = chatId
                        req.topicId = topicFilter
                        req.query = ""
                        req.senderId = null
                        req.fromMessageId = currentAudCursor
                        req.offset = 0
                        req.limit = limit
                        req.filter = TdApi.SearchMessagesFilterAudio()
                    })

                    val found = (searchResult as? TdApi.FoundChatMessages)
                    if (found != null) {
                        currentAudCursor = if (found.nextFromMessageId == 0L) -1L else found.nextFromMessageId
                        fetchAud = currentAudCursor != -1L
                        for (msg in found.messages) extractMediaMessage(msg, seen, results)
                    } else {
                        fetchAud = false
                        currentAudCursor = -1L
                    }
                } catch (e: Exception) {
                    Log.e(TAG, "SearchChatMessages aud filter failed for topic $topicId: ${e.message}")
                    fetchAud = false
                    currentAudCursor = -1L
                }
            }
        }

        // Save cursors for next page
        prefs.edit()
            .putLong("${chatId}_topic${topicId}_doc_page_${page + 1}", currentDocCursor)
            .putLong("${chatId}_topic${topicId}_vid_page_${page + 1}", currentVidCursor)
            .putLong("${chatId}_topic${topicId}_aud_page_${page + 1}", currentAudCursor)
            .apply()

        results.sortByDescending { it.messageId }
        return results
    }

    @Volatile private var cachedCustomChannels: List<String> = emptyList()

    fun getCustomChannels(context: Context): List<String> {
        val prefs = context.getSharedPreferences("teleflix_tdlib_prefs", Context.MODE_PRIVATE)
        val raw = prefs.getString("custom_channels", "") ?: ""
        if (raw.isBlank()) {
            cachedCustomChannels = emptyList()
            return emptyList()
        }
        val list = raw.split(",", " ", "\n", "\r", ";").map { it.trim() }.filter { it.isNotEmpty() }
        cachedCustomChannels = list
        return list
    }

    fun saveCustomChannels(context: Context, channels: List<String>) {
        val prefs = context.getSharedPreferences("teleflix_tdlib_prefs", Context.MODE_PRIVATE)
        prefs.edit().putString("custom_channels", channels.joinToString(",")).apply()
        cachedCustomChannels = channels
    }

    fun getCacheLimitMb(context: Context): Long {
        val prefs = context.getSharedPreferences("teleflix_tdlib_prefs", Context.MODE_PRIVATE)
        return prefs.getLong("cache_limit_mb", 2048L) // Default to 2048MB (2GB)
    }

    fun saveCacheLimitMb(context: Context, limit: Long) {
        val prefs = context.getSharedPreferences("teleflix_tdlib_prefs", Context.MODE_PRIVATE)
        prefs.edit().putLong("cache_limit_mb", limit).apply()
    }

    fun getBufferSizeMb(context: Context): Long {
        val prefs = context.getSharedPreferences("teleflix_tdlib_prefs", Context.MODE_PRIVATE)
        return prefs.getLong("buffer_size_mb", 32L) // Default 32MB
    }

    fun saveBufferSizeMb(context: Context, limit: Long) {
        val prefs = context.getSharedPreferences("teleflix_tdlib_prefs", Context.MODE_PRIVATE)
        prefs.edit().putLong("buffer_size_mb", limit).apply()
    }

    fun getApiId(context: Context): Int {
        val prefs = context.getSharedPreferences("teleflix_tdlib_prefs", Context.MODE_PRIVATE)
        return prefs.getInt("api_id", 0) // Default 0 means unset
    }

    fun saveApiId(context: Context, apiId: Int) {
        val prefs = context.getSharedPreferences("teleflix_tdlib_prefs", Context.MODE_PRIVATE)
        prefs.edit().putInt("api_id", apiId).apply()
    }

    fun getApiHash(context: Context): String {
        val prefs = context.getSharedPreferences("teleflix_tdlib_prefs", Context.MODE_PRIVATE)
        return prefs.getString("api_hash", "") ?: ""
    }

    fun saveApiHash(context: Context, apiHash: String) {
        val prefs = context.getSharedPreferences("teleflix_tdlib_prefs", Context.MODE_PRIVATE)
        prefs.edit().putString("api_hash", apiHash).apply()
    }

    suspend fun searchVideoMessages(
        query: String,
        limit: Int = 1000,
        includeAudio: Boolean = true
    ): List<TelegramVideoMessage> = coroutineScope {
        val results = java.util.Collections.synchronizedList(mutableListOf<TelegramVideoMessage>())
        val seen = java.util.Collections.synchronizedSet(mutableSetOf<Pair<String, Long>>())

        val filters = mutableListOf<TdApi.SearchMessagesFilter?>(
            null, // Native Telegram Default Search: queries ALL messages matching query across all types/captions/files
            TdApi.SearchMessagesFilterVideo(),
            TdApi.SearchMessagesFilterDocument()
        )
        if (includeAudio) {
            filters.add(TdApi.SearchMessagesFilterAudio())
        }

        if (cachedCustomChannels.isEmpty()) {
            try {
                cachedCustomChannels = getCustomChannels(getContext())
            } catch (e: Exception) {
                Log.e(TAG, "Failed to load custom channels: ${e.message}")
            }
        }

        val tasks = mutableListOf<Deferred<*>>()

        for (filter in filters) {
            tasks.add(async(Dispatchers.IO) {
                try {
                    val result = TelegramClient.sendRequest(TdApi.SearchMessages().also { req ->
                        req.chatList = null
                        req.query = query
                        req.offset = ""
                        req.limit = minOf(100, limit)
                        req.filter = filter
                    })
                    val found = (result as? TdApi.FoundMessages)
                    found?.messages?.forEach { msg ->
                        extractMediaMessage(msg, seen, results)
                    }
                } catch (e: Exception) {
                    Log.e(TAG, "SearchMessages error: ${e.message}")
                }
            })
        }

        for (chan in cachedCustomChannels) {
            val chatId = getChatId(chan) ?: continue
            for (filter in filters) {
                tasks.add(async(Dispatchers.IO) {
                    try {
                        val historyResult = TelegramClient.sendRequest(TdApi.SearchChatMessages().also { req ->
                            req.chatId = chatId
                            req.query = query
                            req.senderId = null
                            req.fromMessageId = 0L
                            req.offset = 0
                            req.limit = minOf(100, limit)
                            req.filter = filter
                            req.topicId = null
                        })
                        val found = (historyResult as? TdApi.FoundChatMessages)
                        found?.messages?.forEach { msg ->
                            extractMediaMessage(msg, seen, results)
                        }
                    } catch (e: Exception) {
                        Log.e(TAG, "SearchChatMessages error for $chan: ${e.message}")
                    }
                })
            }
        }

        tasks.awaitAll()

        synchronized(results) {
            results.sortedByDescending { it.messageId }
        }
    }

    private fun resolveDisplayName(rawFileName: String?, caption: String?, defaultExt: String): String {
        val cleanName = rawFileName?.trim() ?: ""
        val isGeneric = cleanName.isEmpty() || cleanName.lowercase() in listOf(
            "default_name.mkv", "default_name.mp4", "video.mp4", "video.mkv", "file.mp4", "file.mkv", "audio.mp3"
        ) || cleanName.lowercase().startsWith("video_") || cleanName.lowercase().startsWith("file_")

        if (isGeneric && !caption.isNullOrBlank()) {
            val captionTitle = caption.lines()
                .map { it.trim() }
                .filter { it.isNotEmpty() && !it.startsWith("http") }
                .take(2)
                .joinToString(" - ") { it.replace(Regex("""\s+"""), " ") }
                .take(80)
            if (captionTitle.isNotBlank()) {
                val ext = if (cleanName.contains('.')) cleanName.substringAfterLast('.') else defaultExt
                return "$captionTitle.$ext"
            }
        }
        return if (cleanName.isNotBlank()) cleanName else "Unnamed_Media.$defaultExt"
    }

    private fun extractMediaMessage(msg: TdApi.Message, seen: MutableSet<Pair<String, Long>>, results: MutableList<TelegramVideoMessage>) {
        when (val content = msg.content) {
            is TdApi.MessageDocument -> {
                val mime = content.document.mimeType?.lowercase() ?: ""
                val filename = resolveDisplayName(content.document.fileName, content.caption?.text, "mkv")
                val ext = filename.substringAfterLast('.', "").lowercase().trim()
                val filenameLower = filename.lowercase()
                
                // Generous video format detection
                val hasVideoExt = ext in listOf("mkv", "mp4", "avi", "mov", "flv", "wmv", "webm", "m4v", "3gp", "ts", "m2ts", "vob")
                val hasVideoMime = mime.startsWith("video/") || mime.contains("matroska")
                val hasVideoKeywords = listOf("mkv", "mp4", "1080p", "720p", "480p", "4k", "hevc", "x265", "x264", "web-dl", "webrip", "bluray").any { filenameLower.contains(it) }
                
                // Audio format detection for documents sent as files
                val hasAudioExt = ext in listOf("mp3", "flac", "aac", "ogg", "opus", "wav", "wma", "m4a", "alac", "aiff", "ape", "wv")
                val hasAudioMime = mime.startsWith("audio/")

                val isNonMediaExt = ext in listOf("srt", "sub", "ass", "vtt", "nfo", "txt", "jpg", "jpeg", "png", "webp", "gif", "pdf", "apk", "torrent", "json", "xml")
                val isArchiveOrSplit = ext in listOf("rar", "7z", "tar", "gz", "bz2")
                val isSplitFile = ext.matches(NUMERIC_EXT_REGEX) || filenameLower.matches(PART_EXT_REGEX)
                
                val isNonMediaZipName = listOf("sub", "subs", "subtitle", "subtitles", "srt", "txt", "nfo", "poster", "font", "apk", "pdf", "doc").any {
                    filenameLower.startsWith(it) || filenameLower.contains("$it.zip") || filenameLower.contains("${it}_") || filenameLower.contains("-$it")
                }
                val isZipFile = ext == "zip" && !isNonMediaZipName && (
                    content.document.document.size >= 10_000_000L || // ZIP >= 10MB
                    hasVideoKeywords || 
                    listOf("movie", "series", "season", "complete", "pack", "mkv", "mp4", "hd", "720", "1080", "4k").any { filenameLower.contains(it) }
                )
                
                val isVideo = !isNonMediaExt && !isArchiveOrSplit && !isSplitFile && !isZipFile && (hasVideoExt || hasVideoMime || hasVideoKeywords)
                val isAudio = !isNonMediaExt && !isArchiveOrSplit && !isSplitFile && !isZipFile && (hasAudioExt || hasAudioMime)
                
                if (!isVideo && !isAudio && !isSplitFile && !isZipFile) return

                val key = filename to content.document.document.size
                val isNew = synchronized(seen) { seen.add(key) }
                if (isNew) {
                    val item = TelegramVideoMessage(
                        messageId = msg.id,
                        chatId = msg.chatId,
                        fileName = filename,
                        fileId = content.document.document.id,
                        fileSize = content.document.document.size,
                        duration = 0,
                        mimeType = mime,
                        caption = content.caption?.text ?: "",
                        thumbnailFileId = content.document.thumbnail?.file?.id
                    )
                    TelegramStreamingProxy.registerFileMessage(item.fileId, item.chatId, item.messageId)
                    synchronized(results) { results.add(item) }
                }
            }
            is TdApi.MessageVideo -> {
                val filename = resolveDisplayName(content.video.fileName, content.caption?.text, "mp4")
                val key = filename to content.video.video.size
                val isNew = synchronized(seen) { seen.add(key) }
                if (isNew) {
                    val item = TelegramVideoMessage(
                        messageId = msg.id,
                        chatId = msg.chatId,
                        fileName = filename,
                        fileId = content.video.video.id,
                        fileSize = content.video.video.size,
                        duration = content.video.duration,
                        mimeType = content.video.mimeType ?: "video/mp4",
                        caption = content.caption?.text ?: "",
                        thumbnailFileId = content.video.thumbnail?.file?.id
                    )
                    TelegramStreamingProxy.registerFileMessage(item.fileId, item.chatId, item.messageId)
                    synchronized(results) { results.add(item) }
                }
            }
            is TdApi.MessageAudio -> {
                val audio = content.audio
                val title = audio.title?.takeIf { it.isNotBlank() }
                val performer = audio.performer?.takeIf { it.isNotBlank() }
                val filename = when {
                    title != null && performer != null -> "$performer - $title"
                    title != null -> title
                    audio.fileName?.isNotBlank() == true -> audio.fileName
                    else -> "Audio_${msg.id}"
                }
                // Add extension if missing
                val displayName = if (filename.contains('.')) filename else {
                    val ext = audio.mimeType?.substringAfter('/')?.let { 
                        when (it) { "mpeg" -> "mp3"; "x-flac" -> "flac"; else -> it }
                    } ?: "mp3"
                    "$filename.$ext"
                }
                val key = displayName to audio.audio.size
                val isNew = synchronized(seen) { seen.add(key) }
                if (isNew) {
                    val item = TelegramVideoMessage(
                        messageId = msg.id,
                        chatId = msg.chatId,
                        fileName = displayName,
                        fileId = audio.audio.id,
                        fileSize = audio.audio.size,
                        duration = audio.duration,
                        mimeType = audio.mimeType ?: "audio/mpeg",
                        caption = content.caption?.text ?: "",
                        thumbnailFileId = audio.albumCoverThumbnail?.file?.id
                    )
                    TelegramStreamingProxy.registerFileMessage(item.fileId, item.chatId, item.messageId)
                    synchronized(results) { results.add(item) }
                }
            }
        }
    }

    suspend fun fetchChannelMedia(
        channelUsernameOrId: String,
        fromMessageId: Long = 0L,
        topicId: Int = 0,
        limit: Int = 100,
        includeAudio: Boolean = true,
        forceRefresh: Boolean = false
    ): Pair<List<TelegramVideoMessage>, Long> = coroutineScope {
        val cacheKey = "$channelUsernameOrId-$fromMessageId-$topicId-$limit-$includeAudio"
        if (!forceRefresh) {
            channelMediaCache[cacheKey]?.let { return@coroutineScope it }
        }

        val results = java.util.Collections.synchronizedList(mutableListOf<TelegramVideoMessage>())
        val seen = java.util.Collections.synchronizedSet(mutableSetOf<Pair<String, Long>>())
        val chatId = getChatId(channelUsernameOrId) ?: return@coroutineScope Pair(emptyList(), 0L)

        // Ensure TDLib actively tracks and syncs this chat
        try {
            TelegramClient.sendRequest(TdApi.OpenChat(chatId))
        } catch (_: Exception) {}

        val topicFilter = if (topicId > 0) TdApi.MessageTopicForum(topicId) else null

        // If forceRefresh or initial fetch (fromMessageId == 0L), actively pull newest server messages
        if (fromMessageId == 0L && forceRefresh) {
            try {
                val syncResult = TelegramClient.sendRequest(TdApi.GetChatHistory().also { req ->
                    req.chatId = chatId
                    req.fromMessageId = 0L
                    req.offset = 0
                    req.limit = 50
                    req.onlyLocal = false
                })
                val msgs = (syncResult as? TdApi.Messages)
                if (msgs != null) {
                    for (msg in msgs.messages) {
                        if (topicId > 0) {
                            val msgTopic = (msg.topicId as? TdApi.MessageTopicForum)?.forumTopicId ?: 0
                            if (msgTopic != topicId) continue
                        }
                        extractMediaMessage(msg, seen, results)
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "Chat history sync before search for $channelUsernameOrId: ${e.message}")
            }
        }

        val filters = mutableListOf<TdApi.SearchMessagesFilter>(
            TdApi.SearchMessagesFilterDocument(),
            TdApi.SearchMessagesFilterVideo()
        )
        if (includeAudio) {
            filters.add(TdApi.SearchMessagesFilterAudio())
        }

        var minNextMessageId = 0L

        val tasks = filters.map { filter ->
            async(Dispatchers.IO) {
                try {
                    val historyResult = TelegramClient.sendRequest(TdApi.SearchChatMessages().also { req ->
                        req.chatId = chatId
                        req.query = ""
                        req.senderId = null
                        req.fromMessageId = fromMessageId
                        req.offset = 0
                        req.limit = limit
                        req.filter = filter
                        req.topicId = topicFilter
                    })
                    val found = (historyResult as? TdApi.FoundChatMessages) ?: return@async 0L

                    for (msg in found.messages) {
                        extractMediaMessage(msg, seen, results)
                    }
                    found.messages.lastOrNull()?.id ?: 0L
                } catch (e: Exception) {
                    Log.e(TAG, "fetchChannelMedia error for $channelUsernameOrId: ${e.message}")
                    0L
                }
            }
        }

        val lastIds = tasks.awaitAll()
        for (lastId in lastIds) {
            if (lastId > 0L && (minNextMessageId == 0L || lastId < minNextMessageId)) {
                minNextMessageId = lastId
            }
        }

        val sorted = results.sortedByDescending { it.messageId }
        if (minNextMessageId == 0L && sorted.isNotEmpty()) {
            minNextMessageId = sorted.last().messageId
        }
        val res = Pair(sorted, minNextMessageId)
        if (sorted.isNotEmpty()) {
            if (channelMediaCache.size > 150) {
                channelMediaCache.keys.take(50).forEach { channelMediaCache.remove(it) }
            }
            channelMediaCache[cacheKey] = res
        }
        return@coroutineScope res
    }

    suspend fun fetchChannelMediaAroundMessage(
        channelUsernameOrId: String,
        targetMsgId: Long,
        topicId: Int = 0,
        limit: Int = 100,
        includeAudio: Boolean = true
    ): Pair<List<TelegramVideoMessage>, Long> = coroutineScope {
        val results = java.util.Collections.synchronizedList(mutableListOf<TelegramVideoMessage>())
        val seen = java.util.Collections.synchronizedSet(mutableSetOf<Pair<String, Long>>())
        val chatId = getChatId(channelUsernameOrId) ?: return@coroutineScope Pair(emptyList(), 0L)
        val topicFilter = if (topicId > 0) TdApi.MessageTopicForum(topicId) else null

        val filters = mutableListOf<TdApi.SearchMessagesFilter>(
            TdApi.SearchMessagesFilterDocument(),
            TdApi.SearchMessagesFilterVideo()
        )
        if (includeAudio) {
            filters.add(TdApi.SearchMessagesFilterAudio())
        }

        var minNextMessageId = 0L

        val tasks = filters.map { filter ->
            async(Dispatchers.IO) {
                try {
                    val historyResult = TelegramClient.sendRequest(TdApi.SearchChatMessages().also { req ->
                        req.chatId = chatId
                        req.query = ""
                        req.senderId = null
                        req.fromMessageId = targetMsgId
                        req.offset = -30
                        req.limit = limit
                        req.filter = filter
                        req.topicId = topicFilter
                    })
                    val found = (historyResult as? TdApi.FoundChatMessages) ?: return@async 0L

                    for (msg in found.messages) {
                        extractMediaMessage(msg, seen, results)
                    }
                    found.messages.lastOrNull()?.id ?: 0L
                } catch (e: Exception) {
                    Log.e(TAG, "fetchChannelMediaAroundMessage search error for $channelUsernameOrId: ${e.message}")
                    0L
                }
            }
        }

        val lastIds = tasks.awaitAll()
        for (lastId in lastIds) {
            if (lastId > 0L && (minNextMessageId == 0L || lastId < minNextMessageId)) {
                minNextMessageId = lastId
            }
        }

        // GetChatHistory fallback around targetMsgId
        try {
            val chatHistoryRes = TelegramClient.sendRequest(TdApi.GetChatHistory().also { req ->
                req.chatId = chatId
                req.fromMessageId = targetMsgId
                req.offset = -20
                req.limit = 50
                req.onlyLocal = false
            })
            val hist = chatHistoryRes as? TdApi.Messages
            hist?.messages?.forEach { msg ->
                if (topicId > 0) {
                    val msgTopic = (msg.topicId as? TdApi.MessageTopicForum)?.forumTopicId ?: 0
                    if (msgTopic != topicId) return@forEach
                }
                extractMediaMessage(msg, seen, results)
            }
        } catch (e: Exception) {
            Log.e(TAG, "GetChatHistory fallback error around $targetMsgId: ${e.message}")
        }

        val sorted = results.sortedByDescending { it.messageId }
        return@coroutineScope Pair(sorted, minNextMessageId)
    }

    suspend fun fetchChannelMediaFromBeginning(
        channelUsernameOrId: String,
        fromMessageId: Long = 1L,
        topicId: Int = 0,
        limit: Int = 100
    ): Pair<List<TelegramVideoMessage>, Long> = coroutineScope {
        val results = java.util.Collections.synchronizedList(mutableListOf<TelegramVideoMessage>())
        val seen = java.util.Collections.synchronizedSet(mutableSetOf<Pair<String, Long>>())
        val chatId = getChatId(channelUsernameOrId) ?: return@coroutineScope Pair(emptyList(), 0L)
        val topicFilter = if (topicId > 0) TdApi.MessageTopicForum(topicId) else null

        val filters: List<TdApi.SearchMessagesFilter?> = listOf(
            null, // Native Telegram Default Search: queries all messages in chat matching query text/captions
            TdApi.SearchMessagesFilterDocument(),
            TdApi.SearchMessagesFilterVideo(),
            TdApi.SearchMessagesFilterAudio()
        )

        val targetFromId = if (fromMessageId > 0L) fromMessageId else 1L
        var maxNextMessageId = 0L

        val tasks = filters.map { filter ->
            async(Dispatchers.IO) {
                try {
                    val historyResult = TelegramClient.sendRequest(TdApi.SearchChatMessages().also { req ->
                        req.chatId = chatId
                        req.query = ""
                        req.senderId = null
                        req.fromMessageId = targetFromId
                        req.offset = -limit + 1
                        req.limit = limit
                        req.filter = filter
                        req.topicId = topicFilter
                    })
                    val found = (historyResult as? TdApi.FoundChatMessages) ?: return@async 0L
                    for (msg in found.messages) {
                        extractMediaMessage(msg, seen, results)
                    }
                    found.messages.maxOfOrNull { it.id } ?: 0L
                } catch (e: Exception) {
                    Log.e(TAG, "fetchChannelMediaFromBeginning search error: ${e.message}")
                    0L
                }
            }
        }.toMutableList()

        // Also query GetChatHistory starting from targetFromId for complete coverage of beginning messages
        tasks.add(
            async(Dispatchers.IO) {
                try {
                    val historyResult = TelegramClient.sendRequest(TdApi.GetChatHistory().also { req ->
                        req.chatId = chatId
                        req.fromMessageId = targetFromId
                        req.offset = -limit + 1
                        req.limit = limit
                        req.onlyLocal = false
                    })
                    val msgs = (historyResult as? TdApi.Messages) ?: return@async 0L
                    for (msg in msgs.messages) {
                        if (topicId > 0) {
                            val msgTopic = (msg.topicId as? TdApi.MessageTopicForum)?.forumTopicId ?: 0
                            if (msgTopic != topicId) continue
                        }
                        extractMediaMessage(msg, seen, results)
                    }
                    msgs.messages.maxOfOrNull { it.id } ?: 0L
                } catch (e: Exception) {
                    Log.e(TAG, "fetchChannelMediaFromBeginning GetChatHistory error: ${e.message}")
                    0L
                }
            }
        )

        val lastIds = tasks.awaitAll()
        for (lastId in lastIds) {
            if (lastId > maxNextMessageId) {
                maxNextMessageId = lastId
            }
        }
        val sorted = results.sortedBy { it.messageId }
        val nextId = if (maxNextMessageId > targetFromId) maxNextMessageId else 0L
        Pair(sorted, nextId)
    }

    suspend fun searchChannelMedia(
        channelUsernameOrId: String,
        query: String,
        topicId: Int = 0,
        limit: Int = 100
    ): List<TelegramVideoMessage> = coroutineScope {
        val results = java.util.Collections.synchronizedList(mutableListOf<TelegramVideoMessage>())
        val seen = java.util.Collections.synchronizedSet(mutableSetOf<Pair<String, Long>>())
        val chatId = getChatId(channelUsernameOrId) ?: return@coroutineScope emptyList()
        val topicFilter = if (topicId > 0) TdApi.MessageTopicForum(topicId) else null

        val filters: List<TdApi.SearchMessagesFilter?> = listOf(
            null, // Native Telegram Default Search: queries all messages in chat matching query text/captions
            TdApi.SearchMessagesFilterDocument(),
            TdApi.SearchMessagesFilterVideo(),
            TdApi.SearchMessagesFilterAudio()
        )

        val tasks = filters.map { filter ->
            async(Dispatchers.IO) {
                try {
                    val searchResult = TelegramClient.sendRequest(TdApi.SearchChatMessages().also { req ->
                        req.chatId = chatId
                        req.query = query
                        req.senderId = null
                        req.fromMessageId = 0
                        req.offset = 0
                        req.limit = limit
                        req.filter = filter
                        req.topicId = topicFilter
                    })
                    val found = (searchResult as? TdApi.FoundChatMessages) ?: return@async
                    for (msg in found.messages) {
                        extractMediaMessage(msg, seen, results)
                    }
                } catch (e: Exception) {
                    Log.e(TAG, "searchChannelMedia error for $channelUsernameOrId: ${e.message}")
                }
            }
        }
        tasks.awaitAll()
        results.sortedByDescending { it.messageId }
    }

    suspend fun fetchPinnedMediaMessages(
        channelUsernameOrId: String,
        topicId: Int = 0
    ): List<TelegramVideoMessage> = coroutineScope {
        val results = java.util.Collections.synchronizedList(mutableListOf<TelegramVideoMessage>())
        val seen = java.util.Collections.synchronizedSet(mutableSetOf<Pair<String, Long>>())
        val chatId = getChatId(channelUsernameOrId) ?: return@coroutineScope emptyList()
        val topicFilter = if (topicId > 0) TdApi.MessageTopicForum(topicId) else null

        // 1. Search all pinned messages in chat
        try {
            val searchResult = TelegramClient.sendRequest(TdApi.SearchChatMessages().also { req ->
                req.chatId = chatId
                req.query = ""
                req.senderId = null
                req.fromMessageId = 0
                req.offset = 0
                req.limit = 100
                req.filter = TdApi.SearchMessagesFilterPinned()
                req.topicId = topicFilter
            })
            val found = (searchResult as? TdApi.FoundChatMessages)
            if (found != null) {
                for (msg in found.messages) {
                    extractMediaMessage(msg, seen, results)
                }
            }
        } catch (e: Exception) {
            Log.e(TAG, "SearchChatMessages filter pinned error: ${e.message}")
        }

        // 2. Fetch main pinned message directly as fallback
        try {
            val pinnedMsg = TelegramClient.sendRequest(TdApi.GetChatPinnedMessage(chatId))
            val msg = (pinnedMsg as? TdApi.Message)
            if (msg != null) {
                extractMediaMessage(msg, seen, results)
            }
        } catch (e: Exception) {
            Log.e(TAG, "GetChatPinnedMessage error: ${e.message}")
        }

        results.sortedByDescending { it.messageId }
    }

    fun getStreamUrl(fileId: Int, fileName: String, expectedSize: Long = 0L, chatId: Long = 0L, messageId: Long = 0L): String =
        TelegramStreamingProxy.getUrl(fileId, fileName, expectedSize, chatId, messageId)

    fun getThumbnailUrl(chatId: Long, messageId: Long, thumbnailFileId: Int? = null): String {
        return if (chatId != 0L && messageId != 0L) {
            TelegramStreamingProxy.getThumbnailUrl(chatId, messageId)
        } else if (thumbnailFileId != null && thumbnailFileId > 0) {
            TelegramStreamingProxy.getThumbnailUrl(thumbnailFileId)
        } else {
            ""
        }
    }

    suspend fun getFreshFileId(chatId: Long, messageId: Long): Int? {
        if (chatId == 0L || messageId == 0L) return null
        return try {
            val msg = TelegramClient.sendRequest(TdApi.GetMessage(chatId, messageId)) as? TdApi.Message ?: return null
            when (val content = msg.content) {
                is TdApi.MessageVideo -> content.video.video.id
                is TdApi.MessageDocument -> content.document.document.id
                is TdApi.MessageAudio -> content.audio.audio.id
                else -> null
            }
        } catch (e: Exception) {
            Log.e(TAG, "Failed to get fresh file id: ${e.message}")
            null
        }
    }

    /**
     * Detects split file groups from a list of messages.
     * Split files have numeric extensions (.001, .002), patterns like .part1, .z01, or identical names.
     * Returns a pair of (grouped split files, remaining individual files).
     */
    data class SplitCandidate(
        val partNum: Int,
        val baseName: String,
        val message: TelegramVideoMessage
    )

    /**
     * Detects split file groups from a list of messages.
     * Split files have numeric extensions (.001, .002), patterns like .part1, .z01, or identical names.
     * Returns a pair of (grouped split files, remaining individual files).
     */
    fun groupSplitFiles(messages: List<TelegramVideoMessage>): Pair<List<SplitFileGroup>, List<TelegramVideoMessage>> {
        val splitPattern = Regex("""^(.+?)\.(\d{1,4})$""")  // matches file.001, file.02, file.zip.01, file.1
        val partPattern = Regex("""^(.+?)[\._\s-]*(?:part|pt|cd)[\._\s-]*(\d{1,4})(\.[a-zA-Z0-9]+)?$""", RegexOption.IGNORE_CASE)  // matches file.part1.rar, file part1.mkv, file-pt1.mp4
        val parenPattern = Regex("""^(.+?)[\._\s-]*\((?:part|pt)?\s*(\d{1,4})\)(\.[a-zA-Z0-9]+)?$""", RegexOption.IGNORE_CASE)  // matches file (1).mkv, file (part 1).mkv
        val zPattern = Regex("""^(.+?)\.z(\d{1,3})$""", RegexOption.IGNORE_CASE) // matches file.z01, file.z1
        
        fun isAudioChannelFalsePositive(rawBase: String, digits: String): Boolean {
            if (digits.length > 2) return false // .001, .0001 are split files, not audio channels
            val lastChar = rawBase.trimEnd().takeLast(1)
            val isAudioChannelDigit = lastChar in listOf("5", "7", "2", "1", "0")
            if (!isAudioChannelDigit) return false

            // If it has a known archive/media extension before the dot, e.g. .zip.01, .mkv.1, .rar.1
            val hasPriorContainerExt = PRIOR_CONTAINER_EXT_REGEX.containsMatchIn(rawBase)
            if (hasPriorContainerExt) return false

            // Check if preceded by audio indicator: DD 5.1, DTS 5.1, AC3 5.1, AAC 2.0, TrueHD 7.1, etc.
            val hasAudioKeyword = AUDIO_CHANNEL_KEYWORD_REGEX.containsMatchIn(rawBase)
            if (hasAudioKeyword) return true

            // Match only classic channel layouts like 5.1, 7.1, 2.0, 2.1, 4.0, 6.1 (avoid matching years like 2021.1)
            if (digits.length == 1 && digits in listOf("0", "1")) {
                val baseTrim = rawBase.trimEnd()
                val prevTwo = if (baseTrim.length >= 2) baseTrim[baseTrim.length - 2] else ' '
                if (!prevTwo.isDigit() && lastChar in listOf("2", "4", "5", "6", "7")) {
                    return true
                }
            }

            return false
        }

        fun normalizeKey(name: String): String {
            val ext = when {
                isZipArchiveFilename(name) -> "zip"
                name.endsWith(".rar", ignoreCase = true) || name.contains(".rar.", ignoreCase = true) -> "rar"
                name.endsWith(".7z", ignoreCase = true) || name.contains(".7z.", ignoreCase = true) -> "7z"
                else -> "video"
            }
            val cleaned = name.lowercase()
                .replace(Regex("""\.(mkv|mp4|avi|mov|wmv|ts|flv|rar|zip|7z)$""", RegexOption.IGNORE_CASE), "")
                .replace(Regex("""[\[\]\(\)\{\}\._\s-]+"""), " ")
                .trim()
            return "$cleaned::$ext"
        }

        val groups = mutableMapOf<String, MutableList<SplitCandidate>>()
        val singles = mutableListOf<TelegramVideoMessage>()
        
        for (msg in messages) {
            val name = msg.fileName
            val splitMatch = splitPattern.find(name)
            val partMatch = partPattern.find(name)
            val parenMatch = parenPattern.find(name)
            val zMatch = zPattern.find(name)
            
            when {
                splitMatch != null && !isAudioChannelFalsePositive(splitMatch.groupValues[1], splitMatch.groupValues[2]) -> {
                    val baseName = splitMatch.groupValues[1]
                    val partNum = splitMatch.groupValues[2].toIntOrNull() ?: 0
                    val key = normalizeKey(baseName)
                    groups.getOrPut(key) { mutableListOf() }.add(SplitCandidate(partNum, baseName, msg))
                }
                partMatch != null -> {
                    val rawBase = partMatch.groupValues[1]
                    val partNum = partMatch.groupValues[2].toIntOrNull() ?: 0
                    val extSuffix = partMatch.groupValues.getOrNull(3) ?: ""
                    val baseName = if (extSuffix.isNotBlank() && !rawBase.endsWith(extSuffix, ignoreCase = true)) {
                        "$rawBase$extSuffix"
                    } else {
                        rawBase
                    }
                    val key = normalizeKey(baseName)
                    groups.getOrPut(key) { mutableListOf() }.add(SplitCandidate(partNum, baseName, msg))
                }
                parenMatch != null -> {
                    val rawBase = parenMatch.groupValues[1]
                    val partNum = parenMatch.groupValues[2].toIntOrNull() ?: 0
                    val extSuffix = parenMatch.groupValues.getOrNull(3) ?: ""
                    val baseName = if (extSuffix.isNotBlank() && !rawBase.endsWith(extSuffix, ignoreCase = true)) {
                        "$rawBase$extSuffix"
                    } else {
                        rawBase
                    }
                    val key = normalizeKey(baseName)
                    groups.getOrPut(key) { mutableListOf() }.add(SplitCandidate(partNum, baseName, msg))
                }
                zMatch != null -> {
                    val baseName = "${zMatch.groupValues[1]}.zip"
                    val partNum = zMatch.groupValues[2].toIntOrNull() ?: 0
                    val key = normalizeKey(baseName)
                    groups.getOrPut(key) { mutableListOf() }.add(SplitCandidate(partNum, baseName, msg))
                }
                else -> {
                    singles.add(msg)
                }
            }
        }

        // Reconcile single base files (Part 1 without explicit 'part' suffix) with their matching split group
        val remainingSingles = mutableListOf<TelegramVideoMessage>()
        for (singleMsg in singles) {
            val singleKey = normalizeKey(singleMsg.fileName)
            val matchingCandidates = groups[singleKey]
            if (matchingCandidates != null && singleMsg.fileSize > 0 && matchingCandidates.none { it.message.messageId == singleMsg.messageId }) {
                val hasPart1 = matchingCandidates.any { it.partNum == 1 }
                if (!hasPart1) {
                    matchingCandidates.add(SplitCandidate(1, singleMsg.fileName, singleMsg))
                } else {
                    remainingSingles.add(singleMsg)
                }
            } else {
                remainingSingles.add(singleMsg)
            }
        }
        
        val splitGroups = mutableListOf<SplitFileGroup>()
        
        for ((_, candidates) in groups) {
            val validCandidates = candidates.filter { it.message.fileSize > 0 }
            if (validCandidates.size < 2) {
                remainingSingles.addAll(validCandidates.map { it.message })
                continue
            }

            // Cluster candidates by message order to separate distinct uploads / releases of the same title
            val sortedByMsg = validCandidates.sortedBy { it.message.messageId }
            val clusters = mutableListOf<MutableList<SplitCandidate>>()
            var currentCluster = mutableListOf<SplitCandidate>()

            for (candidate in sortedByMsg) {
                val isDuplicatePart = currentCluster.any { it.partNum == candidate.partNum }
                val isNewPart1 = candidate.partNum == 1 && currentCluster.size >= 2

                if (isDuplicatePart || isNewPart1) {
                    if (currentCluster.isNotEmpty()) {
                        clusters.add(currentCluster)
                    }
                    currentCluster = mutableListOf(candidate)
                } else {
                    currentCluster.add(candidate)
                }
            }
            if (currentCluster.isNotEmpty()) {
                clusters.add(currentCluster)
            }

            for (cluster in clusters) {
                val validClusterParts = cluster.filter { it.message.fileSize > 0 }
                if (validClusterParts.size >= 2) {
                    val sorted = validClusterParts.sortedWith(compareBy({ it.partNum }, { it.message.messageId }))
                    val clusterBaseName = sorted.first().baseName
                    splitGroups.add(
                        SplitFileGroup(
                            baseName = clusterBaseName,
                            parts = sorted.map { it.message },
                            totalSize = sorted.sumOf { it.message.fileSize }
                        )
                    )
                } else {
                    remainingSingles.addAll(validClusterParts.map { it.message })
                }
            }
        }

        return splitGroups to remainingSingles
    }

    fun isZipArchiveFilename(filename: String?, mimeType: String? = null): Boolean {
        if (filename.isNullOrBlank()) return false
        val lower = filename.lowercase().trim()
        val mime = mimeType?.lowercase()?.trim() ?: ""

        if (mime.contains("application/zip") || mime.contains("application/x-zip-compressed")) return true

        // True ZIP files only: e.g. movie.zip, movie.zip.001
        if (lower.endsWith(".zip") || lower.contains(".zip.")) return true

        return false
    }

    /**
     * Check if a file is a ZIP that could contain streamable media.
     */
    fun isStreamableZip(msg: TelegramVideoMessage): Boolean {
        return isZipArchiveFilename(msg.fileName, msg.mimeType) && msg.fileSize > 1_000_000 // Only ZIPs > 1MB likely contain media
    }

    fun getMergedStreamUrl(
        fileIds: List<Int>,
        fileName: String,
        sizes: List<Long>,
        chatIds: List<Long> = emptyList(),
        messageIds: List<Long> = emptyList()
    ): String = TelegramStreamingProxy.getMergedUrl(fileIds, fileName, sizes, chatIds, messageIds)

    fun getZipStreamUrl(
        fileId: Int,
        innerFileName: String,
        zipSize: Long,
        chatId: Long = 0L,
        messageId: Long = 0L
    ): String = TelegramStreamingProxy.getZipStreamUrl(fileId, innerFileName, zipSize, chatId, messageId)

    /**
     * Groups split file parts while preserving exact chronological/message order of the original list.
     */
    fun groupAndPreserveOrder(messages: List<TelegramVideoMessage>): List<DisplayItem> {
        if (messages.isEmpty()) return emptyList()

        val messageIndexMap = messages.withIndex().associate { (it.value.chatId to it.value.messageId) to it.index }
        val (splitGroups, individualFiles) = groupSplitFiles(messages)

        val items = mutableListOf<DisplayItem>()

        for (group in splitGroups) {
            val minIndex = group.parts.mapNotNull { messageIndexMap[it.chatId to it.messageId] }.minOrNull() ?: 0
            items.add(DisplayItem.Group(group, minIndex))
        }

        for (msg in individualFiles) {
            val index = messageIndexMap[msg.chatId to msg.messageId] ?: 0
            items.add(DisplayItem.Single(msg, index))
        }

        return items.sortedBy { it.sortIndex }
    }

    suspend fun getFreshMediaUrl(chatId: Long, messageId: Long): String? = withContext(Dispatchers.IO) {
        try {
            val msg = TelegramClient.sendRequest(TdApi.GetMessage(chatId, messageId)) as? TdApi.Message ?: return@withContext null
            when (val content = msg.content) {
                is TdApi.MessageDocument -> {
                    val file = content.document.document
                    val filename = resolveDisplayName(content.document.fileName, content.caption?.text, "mkv")
                    if (isZipArchiveFilename(filename) && file.size > 1_000_000) {
                        getZipStreamUrl(file.id, filename, file.size, chatId, messageId)
                    } else {
                        getStreamUrl(file.id, filename, file.size, chatId, messageId)
                    }
                }
                is TdApi.MessageVideo -> {
                    val file = content.video.video
                    val filename = resolveDisplayName(content.video.fileName, content.caption?.text, "mp4")
                    getStreamUrl(file.id, filename, file.size, chatId, messageId)
                }
                is TdApi.MessageAudio -> {
                    val file = content.audio.audio
                    val filename = content.audio.fileName ?: "Audio_${msg.id}.mp3"
                    getStreamUrl(file.id, filename, file.size, chatId, messageId)
                }
                else -> null
            }
        } catch (e: Exception) {
            android.util.Log.e("TelegramRepository", "Failed to refresh media URL for $chatId/$messageId: ${e.message}")
            null
        }
    }

    fun getPlaylistStreamUrl(
        fileIds: List<Int>,
        fileName: String,
        durations: List<Int> = emptyList(),
        sizes: List<Long> = emptyList(),
        chatIds: List<Long> = emptyList(),
        messageIds: List<Long> = emptyList()
    ): String = TelegramStreamingProxy.getPlaylistUrl(fileIds, fileName, durations, sizes, chatIds, messageIds)

    suspend fun getFreshMergedMediaUrl(parts: List<Pair<Long, Long>>, baseName: String, partSizes: List<Long>): String? = withContext(Dispatchers.IO) {
        try {
            val freshFileIds = coroutineScope {
                parts.map { (chatId, messageId) ->
                    async { getFreshFileId(chatId, messageId) }
                }.awaitAll()
            }
            if (freshFileIds.any { it == null }) return@withContext null
            val nonNullIds = freshFileIds.filterNotNull()
            val chatIds = parts.map { it.first }
            val messageIds = parts.map { it.second }
            getMergedStreamUrl(nonNullIds, baseName, partSizes, chatIds, messageIds)
        } catch (e: Exception) {
            android.util.Log.e("TelegramRepository", "Failed to refresh merged media URL for $baseName: ${e.message}")
            null
        }
    }

    suspend fun getFreshPlaylistMediaUrl(parts: List<Pair<Long, Long>>, baseName: String, partDurations: List<Int> = emptyList(), partSizes: List<Long> = emptyList()): String? = withContext(Dispatchers.IO) {
        try {
            val freshFileIds = mutableListOf<Int>()
            val chatIds = mutableListOf<Long>()
            val messageIds = mutableListOf<Long>()
            for ((chatId, messageId) in parts) {
                val fId = getFreshFileId(chatId, messageId) ?: return@withContext null
                freshFileIds.add(fId)
                chatIds.add(chatId)
                messageIds.add(messageId)
            }
            getPlaylistStreamUrl(freshFileIds, baseName, partDurations, partSizes, chatIds, messageIds)
        } catch (e: Exception) {
            android.util.Log.e("TelegramRepository", "Failed to refresh playlist media URL for $baseName: ${e.message}")
            null
        }
    }
}

sealed class DisplayItem {
    abstract val sortIndex: Int

    data class Single(val message: TelegramVideoMessage, override val sortIndex: Int) : DisplayItem()
    data class Group(val group: SplitFileGroup, override val sortIndex: Int) : DisplayItem()
}

package com.teleflix.app

import android.content.Context
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject

object LibraryManager {
    private const val TAG = "LibraryManager"
    private const val PREF_NAME = "teleflix_library"
    private const val KEY_ITEMS = "bookmarked_items"

    @Volatile
    private var cachedBookmarkedIds: Set<String>? = null

    private fun ensureCache(context: Context): Set<String> {
        cachedBookmarkedIds?.let { return it }
        synchronized(this) {
            cachedBookmarkedIds?.let { return it }
            val ids = mutableSetOf<String>()
            val prefs = context.applicationContext.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
            val jsonStr = prefs.getString(KEY_ITEMS, "[]") ?: "[]"
            try {
                val array = JSONArray(jsonStr)
                for (i in 0 until array.length()) {
                    val obj = array.optJSONObject(i) ?: continue
                    val id = obj.optString("id")
                    if (id.isNotBlank()) ids.add(id)
                }
            } catch (e: Exception) {
                Log.e(TAG, "Error loading bookmark cache: ${e.message}")
            }
            cachedBookmarkedIds = ids
            return ids
        }
    }

    fun isBookmarked(context: Context, id: String): Boolean {
        if (id.isBlank()) return false
        return ensureCache(context).contains(id)
    }

    @Synchronized
    fun toggleBookmark(context: Context, item: MediaItem): Boolean {
        val prefs = context.applicationContext.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
        val jsonStr = prefs.getString(KEY_ITEMS, "[]") ?: "[]"
        val array = try { JSONArray(jsonStr) } catch (e: Exception) { JSONArray() }
        val newArray = JSONArray()
        val newIds = mutableSetOf<String>()
        var found = false

        for (i in 0 until array.length()) {
            val obj = array.optJSONObject(i) ?: continue
            val objId = obj.optString("id")
            if (objId == item.id) {
                found = true
            } else {
                newArray.put(obj)
                if (objId.isNotBlank()) newIds.add(objId)
            }
        }

        if (!found) {
            val itemObj = JSONObject().apply {
                put("id", item.id)
                put("title", item.title)
                put("posterUrl", item.posterUrl)
                put("year", item.year)
                put("rating", item.rating)
                put("overview", item.overview)
                put("type", item.type)
                put("streamUrl", item.streamUrl)
                put("originalFileName", item.originalFileName)
                put("fileSize", item.fileSize)
            }
            newArray.put(itemObj)
            if (item.id.isNotBlank()) newIds.add(item.id)
        }

        cachedBookmarkedIds = newIds
        prefs.edit().putString(KEY_ITEMS, newArray.toString()).apply()
        return !found
    }

    @Synchronized
    fun getBookmarkedItems(context: Context): List<MediaItem> {
        val prefs = context.applicationContext.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
        val jsonStr = prefs.getString(KEY_ITEMS, "[]") ?: "[]"
        val list = mutableListOf<MediaItem>()
        val ids = mutableSetOf<String>()
        try {
            val array = JSONArray(jsonStr)
            for (i in (array.length() - 1) downTo 0) {
                val obj = array.optJSONObject(i) ?: continue
                val id = obj.optString("id")
                if (id.isNotBlank()) ids.add(id)
                list.add(
                    MediaItem(
                        id = id,
                        title = obj.optString("title"),
                        posterUrl = obj.optString("posterUrl"),
                        year = obj.optString("year"),
                        rating = obj.optString("rating"),
                        overview = obj.optString("overview"),
                        type = obj.optString("type", "movie"),
                        streamUrl = obj.optString("streamUrl", ""),
                        originalFileName = obj.optString("originalFileName", ""),
                        fileSize = obj.optLong("fileSize", 0L)
                    )
                )
            }
        } catch (e: Exception) {
            Log.e(TAG, "Error reading bookmarked items: ${e.message}")
        }
        cachedBookmarkedIds = ids
        return list
    }

    @Synchronized
    fun clearLibrary(context: Context) {
        cachedBookmarkedIds = emptySet()
        context.applicationContext.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE).edit().clear().apply()
    }
}

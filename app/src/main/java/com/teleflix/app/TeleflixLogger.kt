package com.teleflix.app

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.os.PersistableBundle
import android.util.Log
import java.text.SimpleDateFormat
import java.util.*
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.atomic.AtomicInteger

object TeleflixLogger {
    private const val MAX_LOG_ENTRIES = 800
    private val logQueue = ConcurrentLinkedQueue<String>()
    private val queueSize = AtomicInteger(0)
    private val tokenRedactRegex = Regex("""(token=)[^&\s]+""", RegexOption.IGNORE_CASE)
    private val dateFormat = object : ThreadLocal<SimpleDateFormat>() {
        override fun initialValue(): SimpleDateFormat {
            return SimpleDateFormat("HH:mm:ss.SSS", Locale.US)
        }
    }

    fun log(tag: String, message: String, isError: Boolean = false) {
        val safeMessage = tokenRedactRegex.replace(message, "$1***")
        val timestamp = dateFormat.get()?.format(Date()) ?: ""
        val entry = "[$timestamp] [$tag] $safeMessage"

        if (isError) {
            Log.e(tag, safeMessage)
        } else {
            Log.d(tag, safeMessage)
        }

        logQueue.add(entry)
        if (queueSize.incrementAndGet() > MAX_LOG_ENTRIES) {
            while (queueSize.get() > MAX_LOG_ENTRIES) {
                if (logQueue.poll() != null) {
                    queueSize.decrementAndGet()
                } else {
                    queueSize.set(logQueue.size)
                    break
                }
            }
        }
    }

    fun getFormattedLogs(): String {
        val list = logQueue.toList()
        if (list.isEmpty()) {
            return "--- No Diagnostic Logs Recorded Yet ---"
        }
        return list.joinToString("\n")
    }

    fun copyLogsToClipboard(context: Context): Boolean {
        return try {
            val logs = getFormattedLogs()
            val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            val clip = ClipData.newPlainText("Teleflix Diagnostic Logs", logs)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                clip.description.extras = PersistableBundle().apply {
                    putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true)
                }
            }
            clipboard?.setPrimaryClip(clip)
            true
        } catch (e: Exception) {
            Log.e("TeleflixLogger", "Failed to copy logs: ${e.message}")
            false
        }
    }

    fun clearLogs() {
        logQueue.clear()
        queueSize.set(0)
        log("TeleflixLogger", "Logs cleared by user")
    }

    fun clearLogsOnExit() {
        logQueue.clear()
        queueSize.set(0)
        Log.d("TeleflixLogger", "Diagnostic logs automatically cleared on app exit")
    }
}

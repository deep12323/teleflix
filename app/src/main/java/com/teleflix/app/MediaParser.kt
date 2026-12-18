package com.teleflix.app

import java.util.regex.Pattern

/**
 * High-precision media filename parser for auto-detecting Movies and TV Series from Telegram files.
 * Strips release groups, spam prefixes, resolutions, and audio tags.
 */
object MediaParser {

    data class ParsedMedia(
        val rawName: String,
        val cleanTitle: String,
        val year: Int?,
        val isSeries: Boolean,
        val season: Int?,
        val episode: Int?,
        val quality: String,
        val codec: String
    )

    private val VIDEO_EXT = Pattern.compile("""\.(mkv|mp4|avi|mov|wmv|m4v|webm|ts|m2ts)$""", Pattern.CASE_INSENSITIVE)

    // Match S01E02, 1x02, Season 1 Episode 2, S01-E02, etc.
    private val SE_PATTERN = Pattern.compile(
        """(?<![a-zA-Z0-9])[Ss](\d{1,2})[.\s_-]*[Ee](\d{1,4})(?!\d)""" +
        """|(?<!\d)(?!16[xX]9\b|4[xX]3\b|9[xX]16\b|21[xX]9\b)(\d{1,2})[xX](\d{1,4})(?!\d)""" +
        """|\b[Ss]eason\s*(\d{1,2})\s*[Ee]pisode\s*(\d{1,4})\b""" +
        """|\b[Ss]eason\s*(\d{1,2})\s*[-_.]*\s*[Ee]p?\s*(\d{1,4})\b""",
        Pattern.CASE_INSENSITIVE
    )

    // Match Episode-only: Ep 01, Episode 12 (with leading word boundary)
    private val EPISODE_ONLY = Pattern.compile(
        """\b(?:[Ee]pisode|[Ee]p)[.\s_-]*(\d{1,4})\b""",
        Pattern.CASE_INSENSITIVE
    )

    // Year pattern: 1920 - 2099
    private val YEAR_PATTERN = Pattern.compile("""\b(19\d{2}|20\d{2})\b""")

    // Common resolutions
    private val QUALITY_PATTERN = Pattern.compile("""\b(2160p|4k|uhd|1080p|1080i|720p|480p|576p|360p)\b""", Pattern.CASE_INSENSITIVE)

    // Common codecs and formats
    private val CODEC_PATTERN = Pattern.compile("""\b(hevc|x265|h265|x264|h264|avc|10bit|8bit|hdr10\+?|hdr|dv|dolby\s*vision|remux|bluray|bdrip|web\s*dl|webrip|dvdrip|hdtv)\b""", Pattern.CASE_INSENSITIVE)

    // Spam domain and promo prefixes: e.g. [MkvKing.com], 1TamilMV.yt -, @channel_name -
    private val SPAM_PREFIX = Pattern.compile(
        """^(?:\[[^\]]+\]|\((?![12]\d{3}\))[^\)]*\))\s*[-_–]?\s*""" +
        """|^(?:https?://\S+|www\.\S+|[a-zA-Z0-9.\-_]+\.(?:com|org|net|yt|in|vip|top|cc|me|to))\s*[-_–:]\s*""" +
        """|^@[a-zA-Z0-9_]{3,32}\s*[-_–:]\s*""",
        Pattern.CASE_INSENSITIVE
    )

    // Noise characters to replace with spaces
    private val NOISE = Pattern.compile("""[._\-+]+""")
    private val BRACKETS_REGEX = Regex("""\(.*?\)|\[.*?\]""")
    private val TRAILING_TAGS_REGEX = Regex(
        """\b(2160p|4k|1080p|720p|480p|uhd|bluray|web\s*dl|webrip|hdr|hevc|x265|x264|ddp5\s*1|atmos|dual\s*audio|multi\s*audio|esub)\b.*""",
        RegexOption.IGNORE_CASE
    )
    private val BORDER_PUNCT_REGEX = Regex("""^[^\w]+|[^\w]+$""")

    fun parse(fileName: String, caption: String = ""): ParsedMedia {
        // Strip video container extension
        var work = VIDEO_EXT.matcher(fileName.trim()).replaceAll("")

        // Strip stacked leading release tags or spam domains (up to 4 passes)
        var passes = 0
        while (passes < 4) {
            val next = SPAM_PREFIX.matcher(work).replaceFirst("").trim()
            if (next == work) break
            work = next
            passes++
        }

        // Normalize underscores/dots/hyphens to spaces before word-boundary regexes
        val normWork = NOISE.matcher(work).replaceAll(" ")
        val normCaption = NOISE.matcher(caption).replaceAll(" ")

        // Extract Quality
        val qm = QUALITY_PATTERN.matcher(normWork)
        val quality = if (qm.find()) qm.group(1).uppercase() else {
            val qCaption = QUALITY_PATTERN.matcher(normCaption)
            if (qCaption.find()) qCaption.group(1).uppercase() else ""
        }

        // Extract Codec
        val cm = CODEC_PATTERN.matcher(normWork)
        val codec = if (cm.find()) cm.group(1).uppercase() else ""

        // Check for Season and Episode
        var isSeries = false
        var season: Int? = null
        var episode: Int? = null
        var titlePart = normWork

        val seMatcher = SE_PATTERN.matcher(normWork)
        if (seMatcher.find()) {
            isSeries = true
            val sStr = seMatcher.group(1) ?: seMatcher.group(3) ?: seMatcher.group(5) ?: seMatcher.group(7)
            val eStr = seMatcher.group(2) ?: seMatcher.group(4) ?: seMatcher.group(6) ?: seMatcher.group(8)
            season = sStr?.toIntOrNull()
            episode = eStr?.toIntOrNull()
            titlePart = normWork.substring(0, seMatcher.start())
        } else {
            // Check episode-only
            val epMatcher = EPISODE_ONLY.matcher(normWork)
            if (epMatcher.find()) {
                isSeries = true
                season = 1
                episode = epMatcher.group(1)?.toIntOrNull()
                titlePart = normWork.substring(0, epMatcher.start())
            }
        }

        // Extract Year — pick the last match so titles like "1917 (2019)" and "Blade Runner 2049 (2017)" work
        var year: Int? = null
        var lastYearStart = -1
        val ym = YEAR_PATTERN.matcher(titlePart)
        while (ym.find()) {
            if (ym.start() > 0 || !titlePart.substring(ym.end()).trim().isEmpty()) {
                // Prefer a year that leaves a non-empty title before it
                val candidate = ym.group(1).toIntOrNull()
                if (candidate != null) {
                    val before = titlePart.substring(0, ym.start()).replace(BORDER_PUNCT_REGEX, "").trim()
                    if (before.isNotEmpty()) {
                        year = candidate
                        lastYearStart = ym.start()
                    }
                }
            }
        }
        if (year != null && lastYearStart >= 0) {
            titlePart = titlePart.substring(0, lastYearStart)
        } else if (!isSeries) {
            val ymFull = YEAR_PATTERN.matcher(normWork)
            var fallbackYear: Int? = null
            var fallbackStart = -1
            while (ymFull.find()) {
                val before = normWork.substring(0, ymFull.start()).replace(BORDER_PUNCT_REGEX, "").trim()
                if (before.isNotEmpty()) {
                    fallbackYear = ymFull.group(1).toIntOrNull()
                    fallbackStart = ymFull.start()
                }
            }
            if (fallbackYear != null && fallbackStart >= 0) {
                year = fallbackYear
                titlePart = normWork.substring(0, fallbackStart)
            }
        }

        // Clean up title part
        var clean = titlePart.replace(BRACKETS_REGEX, " ")

        // Strip any trailing audio/quality keywords if they leaked into the title
        clean = clean.replace(TRAILING_TAGS_REGEX, "")

        // Strip non-alphanumeric punctuation from borders
        clean = clean.replace(BORDER_PUNCT_REGEX, "").replace(Regex("""\s+"""), " ").trim()

        if (clean.isBlank()) {
            clean = normWork.replace(BORDER_PUNCT_REGEX, "").replace(Regex("""\s+"""), " ").trim()
        }

        return ParsedMedia(
            rawName = fileName,
            cleanTitle = clean,
            year = year,
            isSeries = isSeries,
            season = season,
            episode = episode,
            quality = quality,
            codec = codec
        )
    }
}

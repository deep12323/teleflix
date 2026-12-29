package com.teleflix.app

import android.content.Context
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.util.TypedValue
import android.widget.TextView

object UITheme {
    // Exact requested color palette
    const val BACKGROUND = "#0B0B0F"
    const val SURFACE = "#15171D"
    const val CARD = "#1B1F29"
    const val PRIMARY = "#E50914"       // Teleflix Crimson
    const val SECONDARY = "#2A2F3A"     // Surface pill/chip
    const val ACCENT_BLUE = "#3B82F6"   // Active blue accent
    const val TEXT_PRIMARY = "#FFFFFF"
    const val TEXT_SECONDARY = "#A3A3A3"
    const val SUCCESS = "#22C55E"
    const val WARNING = "#FACC15"
    const val STROKE_COLOR = "#282D3D"
    const val INPUT_BG = "#15171D"

    fun dpToPx(context: Context, dp: Int): Int {
        return TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            dp.toFloat(),
            context.resources.displayMetrics
        ).toInt()
    }

    fun isLandscape(context: Context): Boolean {
        return context.resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
    }

    fun screenWidthDp(context: Context): Int {
        val dm = context.resources.displayMetrics
        return (dm.widthPixels / dm.density).toInt()
    }

    fun getDialogDimensions(
        context: Context,
        maxLandscapeWidthDp: Int = 720,
        heightFraction: Float = 0.84f
    ): Pair<Int, Int> {
        val metrics = context.resources.displayMetrics
        return if (isLandscape(context)) {
            val w = minOf((metrics.widthPixels * 0.84f).toInt(), dpToPx(context, maxLandscapeWidthDp))
            val h = (metrics.heightPixels * heightFraction.coerceAtLeast(0.86f)).toInt()
            w to h
        } else {
            val w = (metrics.widthPixels * 0.92f).toInt()
            val h = (metrics.heightPixels * heightFraction).toInt()
            w to h
        }
    }

    // Shapes & Drawables (Rounded corners 16-20dp)
    fun createCardShape(
        context: Context,
        bgColorHex: String = CARD,
        cornerRadiusDp: Int = 18,
        strokeColorHex: String = STROKE_COLOR,
        strokeWidthDp: Int = 1
    ): GradientDrawable {
        return GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            setColor(Color.parseColor(bgColorHex))
            cornerRadius = dpToPx(context, cornerRadiusDp).toFloat()
            if (strokeWidthDp > 0) {
                setStroke(dpToPx(context, strokeWidthDp), Color.parseColor(strokeColorHex))
            }
        }
    }

    fun createRippleCardShape(
        context: Context,
        bgColorHex: String = CARD,
        cornerRadiusDp: Int = 18,
        strokeColorHex: String = STROKE_COLOR
    ): RippleDrawable {
        val baseShape = createCardShape(context, bgColorHex, cornerRadiusDp, strokeColorHex, 1)
        val maskShape = createCardShape(context, "#FFFFFF", cornerRadiusDp, "#000000", 0)
        val rippleColor = ColorStateList.valueOf(Color.parseColor("#20FFFFFF"))
        return RippleDrawable(rippleColor, baseShape, maskShape)
    }

    fun createPillDrawable(
        context: Context,
        isSelected: Boolean,
        activeColorHex: String = PRIMARY,
        inactiveColorHex: String = SURFACE
    ): GradientDrawable {
        return GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            setColor(Color.parseColor(if (isSelected) activeColorHex else inactiveColorHex))
            cornerRadius = dpToPx(context, 20).toFloat()
            if (!isSelected) {
                setStroke(dpToPx(context, 1), Color.parseColor(SECONDARY))
            }
        }
    }

    fun createBadgeDrawable(
        context: Context,
        bgColorHex: String,
        cornerRadiusDp: Int = 10
    ): GradientDrawable {
        return GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            setColor(Color.parseColor(bgColorHex))
            cornerRadius = dpToPx(context, cornerRadiusDp).toFloat()
        }
    }

    fun createInputBackground(
        context: Context,
        focused: Boolean = false
    ): GradientDrawable {
        return GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            setColor(Color.parseColor(INPUT_BG))
            cornerRadius = dpToPx(context, 16).toFloat()
            val strokeColor = if (focused) PRIMARY else SECONDARY
            setStroke(dpToPx(context, 1), Color.parseColor(strokeColor))
        }
    }

    // Typography Setup (Avoiding bold everywhere, using clean weight hierarchy)
    fun applyLargeTitleStyle(textView: TextView) {
        textView.textSize = 24f
        textView.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL))
        textView.setTextColor(Color.parseColor(TEXT_PRIMARY))
    }

    fun applySectionTitleStyle(textView: TextView) {
        textView.textSize = 18f
        textView.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL))
        textView.setTextColor(Color.parseColor(TEXT_PRIMARY))
    }

    fun applyCardTitleStyle(textView: TextView) {
        textView.textSize = 14f
        textView.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL))
        textView.setTextColor(Color.parseColor(TEXT_PRIMARY))
    }

    fun applyMetadataStyle(textView: TextView) {
        textView.textSize = 12f
        textView.setTypeface(Typeface.create("sans-serif", Typeface.NORMAL))
        textView.setTextColor(Color.parseColor(TEXT_SECONDARY))
    }

    fun applyCaptionStyle(textView: TextView) {
        textView.textSize = 11f
        textView.setTypeface(Typeface.create("sans-serif", Typeface.NORMAL))
        textView.setTextColor(Color.parseColor(TEXT_SECONDARY))
    }

    data class DialogAction(
        val icon: String,
        val title: String,
        val subtitle: String = "",
        val accentHex: String = ACCENT_BLUE,
        val isDanger: Boolean = false,
        val onClick: () -> Unit
    )

    fun showActionSheet(
        context: Context,
        title: String,
        subtitle: String = "",
        actions: List<DialogAction>,
        cancelText: String = "Cancel"
    ): androidx.appcompat.app.AlertDialog {
        fun dp(v: Int): Int = dpToPx(context, v)

        val root = android.widget.LinearLayout(context).apply {
            orientation = android.widget.LinearLayout.VERTICAL
            background = createCardShape(context, SURFACE, 22, STROKE_COLOR, 1)
            setPadding(dp(16), dp(10), dp(16), dp(14))
        }

        val handleBar = android.view.View(context).apply {
            layoutParams = android.widget.LinearLayout.LayoutParams(dp(40), dp(4)).apply {
                gravity = android.view.Gravity.CENTER_HORIZONTAL
                setMargins(0, 0, 0, dp(12))
            }
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#3B4152"))
                cornerRadius = dp(4).toFloat()
            }
        }
        root.addView(handleBar)

        val titleView = TextView(context).apply {
            text = title
            textSize = 16f
            typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
            setTextColor(Color.WHITE)
            maxLines = 2
            ellipsize = android.text.TextUtils.TruncateAt.END
            setPadding(dp(4), 0, dp(4), if (subtitle.isNotBlank()) dp(2) else dp(10))
        }
        root.addView(titleView)

        if (subtitle.isNotBlank()) {
            val subView = TextView(context).apply {
                text = subtitle
                textSize = 12f
                setTextColor(Color.parseColor(TEXT_SECONDARY))
                maxLines = 2
                ellipsize = android.text.TextUtils.TruncateAt.END
                setPadding(dp(4), 0, dp(4), dp(10))
            }
            root.addView(subView)
        }

        val divider = android.view.View(context).apply {
            layoutParams = android.widget.LinearLayout.LayoutParams(
                android.widget.LinearLayout.LayoutParams.MATCH_PARENT,
                dp(1)
            ).apply {
                setMargins(0, 0, 0, dp(10))
            }
            setBackgroundColor(Color.parseColor(STROKE_COLOR))
        }
        root.addView(divider)

        var dialog: androidx.appcompat.app.AlertDialog? = null
        var dangerDividerAdded = false

        val scroll = android.widget.ScrollView(context).apply {
            isVerticalScrollBarEnabled = false
        }
        val listCol = android.widget.LinearLayout(context).apply {
            orientation = android.widget.LinearLayout.VERTICAL
        }

        for (action in actions) {
            if (action.isDanger && !dangerDividerAdded && listCol.childCount > 0) {
                dangerDividerAdded = true
                val d = android.view.View(context).apply {
                    layoutParams = android.widget.LinearLayout.LayoutParams(
                        android.widget.LinearLayout.LayoutParams.MATCH_PARENT,
                        dp(1)
                    ).apply {
                        setMargins(dp(4), dp(2), dp(4), dp(10))
                    }
                    setBackgroundColor(Color.parseColor("#2A2E3B"))
                }
                listCol.addView(d)
            }

            val cardBg = if (action.isDanger) "#1FE50914" else CARD
            val cardStroke = if (action.isDanger) "#44E50914" else STROKE_COLOR

            val rowCard = android.widget.LinearLayout(context).apply {
                orientation = android.widget.LinearLayout.HORIZONTAL
                gravity = android.view.Gravity.CENTER_VERTICAL
                background = createRippleCardShape(context, cardBg, 14, cardStroke)
                setPadding(dp(12), dp(11), dp(14), dp(11))
                layoutParams = android.widget.LinearLayout.LayoutParams(
                    android.widget.LinearLayout.LayoutParams.MATCH_PARENT,
                    android.widget.LinearLayout.LayoutParams.WRAP_CONTENT
                ).apply {
                    setMargins(0, 0, 0, dp(8))
                }
                isClickable = true
                isFocusable = true
                setOnClickListener {
                    dialog?.dismiss()
                    action.onClick()
                }
            }

            val accentColor = Color.parseColor(action.accentHex)
            val badgeBg = Color.argb(
                if (action.isDanger) 46 else 36,
                Color.red(accentColor),
                Color.green(accentColor),
                Color.blue(accentColor)
            )
            val iconBadge = TextView(context).apply {
                text = action.icon
                textSize = 15f
                typeface = Typeface.DEFAULT_BOLD
                setTextColor(accentColor)
                gravity = android.view.Gravity.CENTER
                layoutParams = android.widget.LinearLayout.LayoutParams(dp(36), dp(36)).apply {
                    setMargins(0, 0, dp(12), 0)
                }
                background = GradientDrawable().apply {
                    shape = GradientDrawable.RECTANGLE
                    setColor(badgeBg)
                    cornerRadius = dp(10).toFloat()
                }
            }
            rowCard.addView(iconBadge)

            val textCol = android.widget.LinearLayout(context).apply {
                orientation = android.widget.LinearLayout.VERTICAL
                layoutParams = android.widget.LinearLayout.LayoutParams(0, android.widget.LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            }
            textCol.addView(TextView(context).apply {
                text = action.title
                textSize = 14f
                typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
                setTextColor(if (action.isDanger) Color.parseColor("#FF6B6B") else Color.WHITE)
                maxLines = 1
                ellipsize = android.text.TextUtils.TruncateAt.END
            })
            if (action.subtitle.isNotBlank()) {
                textCol.addView(TextView(context).apply {
                    text = action.subtitle
                    textSize = 11.5f
                    setTextColor(Color.parseColor(if (action.isDanger) "#FCA5A5" else TEXT_SECONDARY))
                    maxLines = 1
                    ellipsize = android.text.TextUtils.TruncateAt.END
                    setPadding(0, dp(1), 0, 0)
                })
            }
            rowCard.addView(textCol)
            rowCard.addView(TextView(context).apply {
                text = "›"
                textSize = 18f
                setTextColor(Color.parseColor(if (action.isDanger) "#B91C1C" else "#64748B"))
                setPadding(dp(8), 0, 0, 0)
            })
            listCol.addView(rowCard)
        }

        scroll.addView(listCol)
        root.addView(scroll, android.widget.LinearLayout.LayoutParams(
            android.widget.LinearLayout.LayoutParams.MATCH_PARENT,
            android.widget.LinearLayout.LayoutParams.WRAP_CONTENT,
            1f
        ))

        root.addView(TextView(context).apply {
            text = cancelText
            textSize = 14f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            setTextColor(Color.parseColor("#CBD5E1"))
            gravity = android.view.Gravity.CENTER
            background = createRippleCardShape(context, SECONDARY, 14, STROKE_COLOR)
            setPadding(0, dp(11), 0, dp(11))
            layoutParams = android.widget.LinearLayout.LayoutParams(
                android.widget.LinearLayout.LayoutParams.MATCH_PARENT,
                android.widget.LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                setMargins(0, dp(4), 0, 0)
            }
            isClickable = true
            isFocusable = true
            setOnClickListener { dialog?.dismiss() }
        })

        val built = androidx.appcompat.app.AlertDialog.Builder(context)
            .setView(root)
            .create()
        dialog = built
        built.window?.apply {
            setBackgroundDrawable(android.graphics.drawable.ColorDrawable(Color.TRANSPARENT))
            setGravity(android.view.Gravity.BOTTOM)
            attributes = attributes.apply { y = dp(12) }
        }
        built.show()
        built.window?.apply {
            val metrics = context.resources.displayMetrics
            val targetW = if (isLandscape(context)) {
                minOf((metrics.widthPixels * 0.72f).toInt(), dp(560))
            } else {
                (metrics.widthPixels * 0.94f).toInt()
            }
            setLayout(targetW, android.view.ViewGroup.LayoutParams.WRAP_CONTENT)
        }
        return built
    }

    fun showConfirmDialog(
        context: Context,
        title: String,
        message: String,
        positiveText: String,
        negativeText: String = "Cancel",
        neutralText: String? = null,
        icon: String? = null,
        isDanger: Boolean = false,
        accentHex: String = if (isDanger) PRIMARY else ACCENT_BLUE,
        onPositive: () -> Unit,
        onNegative: (() -> Unit)? = null,
        onNeutral: (() -> Unit)? = null
    ): androidx.appcompat.app.AlertDialog {
        val msgView = TextView(context).apply {
            text = message
            textSize = 13.5f
            setTextColor(Color.parseColor("#CBD5E1"))
            setLineSpacing(dpToPx(context, 2).toFloat(), 1f)
        }
        return showCustomCardDialog(
            context = context,
            title = title,
            contentView = msgView,
            positiveText = positiveText,
            negativeText = negativeText,
            neutralText = neutralText,
            icon = icon,
            isDanger = isDanger,
            accentHex = accentHex,
            onPositive = onPositive,
            onNegative = onNegative,
            onNeutral = onNeutral
        )
    }

    fun showCustomCardDialog(
        context: Context,
        title: String,
        contentView: android.view.View,
        positiveText: String? = null,
        negativeText: String = "Close",
        neutralText: String? = null,
        icon: String? = null,
        isDanger: Boolean = false,
        accentHex: String = if (isDanger) PRIMARY else ACCENT_BLUE,
        onPositive: (() -> Unit)? = null,
        onNegative: (() -> Unit)? = null,
        onNeutral: (() -> Unit)? = null
    ): androidx.appcompat.app.AlertDialog {
        fun dp(v: Int): Int = dpToPx(context, v)
        val accentColor = Color.parseColor(accentHex)

        val root = android.widget.LinearLayout(context).apply {
            orientation = android.widget.LinearLayout.VERTICAL
            background = createCardShape(context, SURFACE, 20, STROKE_COLOR, 1)
            setPadding(dp(18), dp(18), dp(18), dp(16))
        }

        val headerRow = android.widget.LinearLayout(context).apply {
            orientation = android.widget.LinearLayout.HORIZONTAL
            gravity = android.view.Gravity.CENTER_VERTICAL
            setPadding(0, 0, 0, dp(12))
        }
        if (!icon.isNullOrBlank()) {
            val badgeBg = Color.argb(
                40,
                Color.red(accentColor),
                Color.green(accentColor),
                Color.blue(accentColor)
            )
            headerRow.addView(TextView(context).apply {
                text = icon
                textSize = 15f
                typeface = Typeface.DEFAULT_BOLD
                setTextColor(accentColor)
                gravity = android.view.Gravity.CENTER
                layoutParams = android.widget.LinearLayout.LayoutParams(dp(34), dp(34)).apply {
                    setMargins(0, 0, dp(10), 0)
                }
                background = GradientDrawable().apply {
                    shape = GradientDrawable.RECTANGLE
                    setColor(badgeBg)
                    cornerRadius = dp(10).toFloat()
                }
            })
        }
        headerRow.addView(TextView(context).apply {
            text = title
            textSize = 16f
            typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
            setTextColor(Color.WHITE)
            layoutParams = android.widget.LinearLayout.LayoutParams(0, android.widget.LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            maxLines = 2
            ellipsize = android.text.TextUtils.TruncateAt.END
        })
        root.addView(headerRow)

        root.addView(contentView, android.widget.LinearLayout.LayoutParams(
            android.widget.LinearLayout.LayoutParams.MATCH_PARENT,
            android.widget.LinearLayout.LayoutParams.WRAP_CONTENT,
            1f
        ).apply {
            setMargins(0, 0, 0, dp(16))
        })

        var dialog: androidx.appcompat.app.AlertDialog? = null

        val btnRow = android.widget.LinearLayout(context).apply {
            orientation = android.widget.LinearLayout.HORIZONTAL
            gravity = android.view.Gravity.CENTER_VERTICAL or android.view.Gravity.END
        }

        if (!neutralText.isNullOrBlank()) {
            btnRow.addView(TextView(context).apply {
                text = neutralText
                textSize = 13f
                typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
                setTextColor(Color.parseColor("#CBD5E1"))
                gravity = android.view.Gravity.CENTER
                background = createRippleCardShape(context, CARD, 12, STROKE_COLOR)
                setPadding(dp(12), dp(10), dp(12), dp(10))
                layoutParams = android.widget.LinearLayout.LayoutParams(
                    android.widget.LinearLayout.LayoutParams.WRAP_CONTENT,
                    android.widget.LinearLayout.LayoutParams.WRAP_CONTENT
                ).apply {
                    setMargins(0, 0, dp(8), 0)
                }
                isClickable = true
                isFocusable = true
                setOnClickListener {
                    dialog?.dismiss()
                    onNeutral?.invoke()
                }
            })
        }

        btnRow.addView(TextView(context).apply {
            text = negativeText
            textSize = 13f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            setTextColor(Color.parseColor("#CBD5E1"))
            gravity = android.view.Gravity.CENTER
            background = createRippleCardShape(context, SECONDARY, 12, STROKE_COLOR)
            setPadding(dp(14), dp(10), dp(14), dp(10))
            layoutParams = android.widget.LinearLayout.LayoutParams(
                android.widget.LinearLayout.LayoutParams.WRAP_CONTENT,
                android.widget.LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                if (!positiveText.isNullOrBlank()) setMargins(0, 0, dp(8), 0)
            }
            isClickable = true
            isFocusable = true
            setOnClickListener {
                dialog?.dismiss()
                onNegative?.invoke()
            }
        })

        if (!positiveText.isNullOrBlank()) {
            val posBg = if (isDanger) PRIMARY else accentHex
            btnRow.addView(TextView(context).apply {
                text = positiveText
                textSize = 13f
                typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
                setTextColor(Color.WHITE)
                gravity = android.view.Gravity.CENTER
                background = createRippleCardShape(context, posBg, 12, posBg)
                setPadding(dp(14), dp(10), dp(14), dp(10))
                isClickable = true
                isFocusable = true
                setOnClickListener {
                    dialog?.dismiss()
                    onPositive?.invoke()
                }
            })
        }

        root.addView(btnRow)

        val built = androidx.appcompat.app.AlertDialog.Builder(context)
            .setView(root)
            .create()
        dialog = built
        built.window?.setBackgroundDrawable(android.graphics.drawable.ColorDrawable(Color.TRANSPARENT))
        built.show()
        built.window?.apply {
            val metrics = context.resources.displayMetrics
            val targetW = if (isLandscape(context)) {
                minOf((metrics.widthPixels * 0.72f).toInt(), dp(540))
            } else {
                (metrics.widthPixels * 0.90f).toInt()
            }
            setLayout(targetW, android.view.ViewGroup.LayoutParams.WRAP_CONTENT)
        }
        return built
    }
}

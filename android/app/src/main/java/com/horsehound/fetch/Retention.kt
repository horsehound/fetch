package com.horsehound.fetch

import kotlin.math.roundToLong

/**
 * How long unpinned items stay on the hub before they are deleted for good.
 * Every device on a feed shares this; it lives on the hub. Hours, 0 = until
 * someone deletes them.
 */
data class Retention(
    val hours: Double,
    val defaultHours: Double,
    /** The longest this hub allows; 0 = no limit. */
    val maxHours: Double,
    /** Hubs from before this setting only report it. */
    val adjustable: Boolean,
) {
    /** What to offer: the usual choices this hub allows, plus the current one and the hub's default. */
    val choices: List<Double>
        get() {
            val allowed = { h: Double -> maxHours <= 0 || (h > 0 && h <= maxHours) }
            val out = STANDARD.filter(allowed).toMutableList()
            if (hours !in out) out += hours
            if (defaultHours !in out && allowed(defaultHours)) out += defaultHours
            return out.sortedBy { if (it <= 0) Double.MAX_VALUE else it }
        }

    /** How many of these items would go at once if [newHours] were chosen. */
    fun wouldDelete(items: List<Item>, newHours: Double, now: Long = System.currentTimeMillis()): Int {
        if (newHours <= 0 || (hours > 0 && newHours >= hours)) return 0
        val cutoff = now - (newHours * 3_600_000).roundToLong()
        return items.count { !it.pinned && it.created < cutoff }
    }

    companion object {
        val STANDARD = listOf(1.0, 24.0, 72.0, 168.0, 336.0, 720.0, 2160.0, 8760.0, 0.0)

        /** Reads the hub's /api/info answer. */
        fun parse(json: String): Retention {
            val o = Json.parse(json) as? Map<*, *> ?: throw Json.Invalid("Not an object.")
            val hours = o["ttl_hours"] as? Double ?: 0.0
            return Retention(
                hours = hours,
                defaultHours = o["ttl_default_hours"] as? Double ?: hours,
                maxHours = o["ttl_max_hours"] as? Double ?: 0.0,
                adjustable = o.containsKey("ttl_custom"),
            )
        }

        /** "never", "1 hour", "3 days", "1 year". */
        fun label(hours: Double): String = when {
            hours <= 0 -> "never"
            hours < 1 -> "${(hours * 60).roundToLong()} minutes"
            hours == 8760.0 -> "1 year"
            hours == 24.0 -> "1 day"
            hours >= 48 && hours % 24 == 0.0 -> "${(hours / 24).roundToLong()} days"
            hours.roundToLong() == 1L -> "1 hour"
            else -> "${hours.roundToLong()} hours"
        }
    }
}

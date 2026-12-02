package com.horsehound.fetch

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RetentionTest {
    @Test
    fun readsWhatTheHubSays() {
        val r = Retention.parse("""{"ttl_hours":720,"ttl_default_hours":168,"ttl_max_hours":0,"ttl_custom":true,"owner":true}""")
        assertEquals(Retention(720.0, 168.0, 0.0, true), r)
    }

    @Test
    fun anOlderHubOnlyReportsIt() {
        val r = Retention.parse("""{"ttl_hours":168,"owner":true}""")
        assertFalse(r.adjustable)
        assertEquals(168.0, r.defaultHours, 0.0)
    }

    @Test
    fun guestsOnlySeeWhatTheHubAllows() {
        val r = Retention(hours = 168.0, defaultHours = 168.0, maxHours = 168.0, adjustable = true)
        assertEquals(listOf(1.0, 24.0, 72.0, 168.0), r.choices)
    }

    @Test
    fun anUnusualTimeIsStillOfferedAndNeverComesLast() {
        val r = Retention(hours = 48.0, defaultHours = 168.0, maxHours = 0.0, adjustable = true)
        assertTrue(48.0 in r.choices)
        assertEquals(0.0, r.choices.last(), 0.0)
    }

    @Test
    fun labels() {
        assertEquals("never", Retention.label(0.0))
        assertEquals("30 minutes", Retention.label(0.5))
        assertEquals("1 hour", Retention.label(1.0))
        assertEquals("1 day", Retention.label(24.0))
        assertEquals("36 hours", Retention.label(36.0))
        assertEquals("7 days", Retention.label(168.0))
        assertEquals("1 year", Retention.label(8760.0))
    }

    @Test
    fun countsWhatAShorterTimeWouldDelete() {
        val now = 10_000_000_000L
        val old = Item("a", kind = "text", created = now - 5 * 3_600_000L)
        val oldPinned = Item("b", kind = "text", created = now - 5 * 3_600_000L, pinned = true)
        val fresh = Item("c", kind = "text", created = now - 60_000L)
        val r = Retention(168.0, 168.0, 0.0, true)
        assertEquals(1, r.wouldDelete(listOf(old, oldPinned, fresh), 1.0, now))
        assertEquals(0, r.wouldDelete(listOf(old), 720.0, now))
        assertEquals(0, r.wouldDelete(listOf(old), 0.0, now))
    }
}

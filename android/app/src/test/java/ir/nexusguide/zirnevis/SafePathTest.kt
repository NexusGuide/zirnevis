package ir.nexusguide.zirnevis

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files

class SafePathTest {
    private fun tmp(): File = Files.createTempDirectory("zfsafe").toFile()

    @Test
    fun dotDotDoesNotEscape() {
        val root = tmp(); val cache = File(root, "cache").apply { mkdirs() }; val files = File(root, "files").apply { mkdirs() }
        val secret = File(files, "vault.bin").apply { writeText("x") }
        val inCache = File(cache, "xfer").apply { mkdirs() }.let { File(it, "a.wav").apply { writeText("a") } }
        assertTrue(SafePath.inside(cache, inCache))
        assertNotNull(SafePath.under(cache, inCache.path))
        val sneaky = cache.path + "/xfer/../../files/vault.bin"
        assertTrue("string check is fooled", sneaky.startsWith(cache.path))
        assertFalse(SafePath.inside(cache, File(sneaky)))
        assertNull(SafePath.under(cache, sneaky))
        assertTrue(secret.exists())
    }

    @Test
    fun siblingWithSamePrefixIsOutside() {
        val root = tmp(); val cache = File(root, "cache").apply { mkdirs() }
        val other = File(root, "cache2").apply { mkdirs() }.let { File(it, "x").apply { writeText("x") } }
        assertFalse(SafePath.inside(cache, other))
        assertNull(SafePath.under(cache, other.path))
        assertNull("the folder itself is not a file in it", SafePath.under(cache, cache.path))
        assertNull(SafePath.under(cache, ""))
        assertNull(SafePath.under(cache, File(cache, "missing").path))
        assertNotNull(SafePath.under(cache, File(cache, "new.bin").path, mustExist = false))
    }

    @Test
    fun pruneKeepsFreshAndBusyFiles() {
        val d = tmp(); val now = System.currentTimeMillis()
        val old = File(d, "123-old.wav").apply { writeText("x"); setLastModified(now - 10 * 3600_000L) }
        val fresh = File(d, "456-new.wav").apply { writeText("x") }
        val src = File(d, "src-ab-video.mp4").apply { writeText("x"); setLastModified(now - 10 * 3600_000L) }
        val busy = File(d, "789-busy.wav").apply { writeText("x"); setLastModified(now - 10 * 3600_000L) }
        val n = SafePath.prune(d, now, 6 * 3600_000L, 3 * 24 * 3600_000L, "src-", setOf(busy.path))
        assertEquals(1, n)
        assertFalse(old.exists()); assertTrue(fresh.exists()); assertTrue(src.exists()); assertTrue(busy.exists())
    }

}

#!/usr/bin/env bash
# Builds a small repository with one change of every kind, for trying difficode and for the demo page.
# Usage: scripts/sample-repo.sh <empty directory>
set -euo pipefail
dir="${1:?usage: sample-repo.sh <empty directory>}"
mkdir -p "$dir" && cd "$dir"
git init -q -b main .
git config user.name "Sample" && git config user.email "sample@example.com"

mkdir -p app/src/main/kotlin/backlog app/src/test/kotlin/backlog web/src docs
cat > app/src/main/kotlin/backlog/BacklogRepository.kt <<'KT'
package backlog

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

/**
 * Reads and updates the player's backlog.
 */
class BacklogRepository(
    private val dao: BacklogDao,
    private val clock: Clock,
) {
    fun observe(): Flow<List<BacklogEntry>> =
        dao.observeAll().map { rows -> rows.map(BacklogRow::toEntry) }

    suspend fun add(gameId: Long) {
        dao.insert(BacklogRow(gameId = gameId, status = "backlog", addedAt = clock.now()))
    }

    suspend fun setStatus(gameId: Long, status: String) {
        dao.updateStatus(gameId, status)
    }

    suspend fun remove(gameId: Long) {
        dao.delete(gameId)
    }
}
KT
cat > app/src/main/kotlin/backlog/BacklogEntry.kt <<'KT'
package backlog

data class BacklogEntry(
    val gameId: Long,
    val status: String,
    val addedAt: Long,
)

fun BacklogRow.toEntry() = BacklogEntry(gameId, status, addedAt)
KT
cat > app/src/main/kotlin/backlog/LegacyStatus.kt <<'KT'
package backlog

@Deprecated("Use Status")
object LegacyStatus {
    const val BACKLOG = "backlog"
    const val PLAYING = "playing"
    const val DONE = "done"
}
KT
cat > app/src/test/kotlin/backlog/BacklogRepositoryTest.kt <<'KT'
package backlog

import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

class BacklogRepositoryTest {
    private val dao = FakeBacklogDao()
    private val repository = BacklogRepository(dao, FixedClock(1_000))

    @Test
    fun `add stores the game in the backlog`() = runTest {
        repository.add(42)

        assertEquals("backlog", dao.rows.single().status)
    }
}
KT
cat > web/src/status-badge.ts <<'TS'
type Status = "backlog" | "playing" | "done";

const LABELS: Record<Status, string> = {
  backlog: "Backlog",
  playing: "Playing",
  done: "Done",
};

export function statusBadge(status: Status): HTMLElement {
  const badge = document.createElement("span");
  badge.className = `badge badge-${status}`;
  badge.textContent = LABELS[status];
  return badge;
}
TS
cat > web/src/format.ts <<'TS'
const MINUTES_PER_HOUR = 60;

/** Play time as shown on a game card. */
export function formatHours(minutes: number): string {
  if (minutes <= 0) {
    return "Not played";
  }
  return `${Math.round(minutes / MINUTES_PER_HOUR)} h`;
}

export function formatCount(count: number, noun: string): string {
  return count === 1 ? `1 ${noun}` : `${count} ${noun}s`;
}
TS
cat > docs/backlog.md <<'MD'
# Backlog

A game is in one of three states: backlog, playing or done.
MD
git add -A && git commit -q -m "Backlog with string statuses"

# The change under review.
cat > app/src/main/kotlin/backlog/Status.kt <<'KT'
package backlog

/** Where a game sits in the player's backlog. */
enum class Status(val key: String) {
    Backlog("backlog"),
    Playing("playing"),
    Done("done"),
    Dropped("dropped");

    companion object {
        fun fromKey(key: String): Status =
            entries.firstOrNull { it.key == key } ?: Backlog
    }
}
KT
cat > app/src/main/kotlin/backlog/BacklogRepository.kt <<'KT'
package backlog

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

/**
 * Reads and updates the player's backlog.
 *
 * Statuses are stored by [Status.key], so older rows keep working.
 */
class BacklogRepository(
    private val dao: BacklogDao,
    private val clock: Clock,
) {
    fun observe(): Flow<List<BacklogEntry>> =
        dao.observeAll().map { rows -> rows.map(BacklogRow::toEntry) }

    suspend fun add(gameId: Long) {
        dao.insert(BacklogRow(gameId = gameId, status = Status.Backlog.key, addedAt = clock.now()))
    }

    suspend fun setStatus(gameId: Long, status: Status) {
        if (status == Status.Done) {
            dao.updateStatus(gameId, status.key, finishedAt = clock.now())
            return
        }
        dao.updateStatus(gameId, status.key, finishedAt = null)
    }

    suspend fun remove(gameId: Long) {
        dao.delete(gameId)
    }
}
KT
cat > app/src/main/kotlin/backlog/BacklogEntry.kt <<'KT'
package backlog

data class BacklogEntry(
    val gameId: Long,
    val status: Status,
    val addedAt: Long,
    val finishedAt: Long? = null,
)

fun BacklogRow.toEntry() = BacklogEntry(gameId, Status.fromKey(status), addedAt, finishedAt)
KT
git rm -q app/src/main/kotlin/backlog/LegacyStatus.kt
cat > app/src/test/kotlin/backlog/BacklogRepositoryTest.kt <<'KT'
package backlog

import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class BacklogRepositoryTest {
    private val dao = FakeBacklogDao()
    private val repository = BacklogRepository(dao, FixedClock(1_000))

    @Test
    fun `add stores the game in the backlog`() = runTest {
        repository.add(42)

        assertEquals(Status.Backlog.key, dao.rows.single().status)
    }

    @Test
    fun `finishing a game records when it was finished`() = runTest {
        repository.add(42)

        repository.setStatus(42, Status.Done)

        assertEquals(1_000, dao.rows.single().finishedAt)
    }

    @Test
    fun `moving a game back clears the finish time`() = runTest {
        repository.add(42)
        repository.setStatus(42, Status.Done)

        repository.setStatus(42, Status.Playing)

        assertNull(dao.rows.single().finishedAt)
    }
}
KT
cat > web/src/status-badge.ts <<'TS'
type Status = "backlog" | "playing" | "done" | "dropped";

const LABELS: Record<Status, string> = {
  backlog: "Backlog",
  playing: "Playing",
  done: "Done",
  dropped: "Dropped",
};

export function statusBadge(status: Status, finishedAt?: number): HTMLElement {
  const badge = document.createElement("span");
  badge.className = `badge badge-${status}`;
  badge.textContent = LABELS[status];
  if (status === "done" && finishedAt !== undefined) {
    badge.title = new Date(finishedAt).toLocaleDateString();
  }
  return badge;
}
TS
git mv web/src/format.ts web/src/duration.ts
cat > web/src/duration.ts <<'TS'
const MINUTES_PER_HOUR = 60;

/** Play time as shown on a game card. */
export function formatHours(minutes: number): string {
  if (minutes <= 0) {
    return "Not played";
  }
  const hours = minutes / MINUTES_PER_HOUR;
  return hours < 10 ? `${hours.toFixed(1)} h` : `${Math.round(hours)} h`;
}

export function formatCount(count: number, noun: string): string {
  return count === 1 ? `1 ${noun}` : `${count} ${noun}s`;
}
TS
cat > docs/backlog.md <<'MD'
# Backlog

A game is in one of four states: backlog, playing, done or dropped.

Finishing a game records the time. Moving it back to another state clears it.
MD

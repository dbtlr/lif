# Architecture constraints

Start with the [principles](principles.md). These constraints are the rules that keep lif working as intended where the code alone does not show the rule. Breaking one is a defect. The [glossary](glossary.md) defines the terms.

## The board

**One resolver finds the board.** Every command reaches the board through one resolver. From any worktree of a clone, the resolver finds the config in `.lif/` in the primary checkout and the database in `lif/` under the shared git directory, or in `.lif/` while it is left there, as the third rule here states. Outside git, it finds the nearest `.lif/` at or above the working directory, which holds both. Nothing else opens `.lif/` relative to the current directory, and nothing else builds the path of the database.

A second lookup would give a worktree its own empty board, and two agents in one clone would stop seeing each other's work. `src/board.test.ts` proves that the resolver finds the same config and the same database from the primary checkout, its worktrees, and its subdirectories.

**The database lives outside the primary checkout.** A sandboxed agent in a linked worktree cannot write the primary checkout. The Claude Code sandbox lets that agent write the shared git directory. A sandbox that allows no write outside the worktree, such as the Codex workspace sandbox, must be granted the folder that holds the database, wherever that folder is. So the database, which every command that records or changes a task writes, belongs under the shared git directory. The config, which a person edits, stays in the primary checkout.

A database in `.lif/` would stop every sandboxed agent in a linked worktree from recording its work.

**A database left in the board directory stays in use.** A board made before its folder was a git repository has its database in `.lif/`. While there is no database under the shared git directory, the resolver names that file as the database, and names where it belongs. Where the resolver finds that file, lif starts no second database. In a repository, a file in `.lif/` that a relocation has emptied and marked as relocated is not a database, and lif passes over it together with the database log beside it (`lif.db-wal` or `lif.db-journal`), whether or not there is a database under the shared git directory. When a symbolic link leads to that file, this is the log where the link ends. A log beside the link itself still stops lif, as the rule on a log without its database states. A relocation that was killed can leave the mark in the log of the file only, so lif reads the two together.

An empty database under the shared git directory would hide every task the board already holds.

**A database log without its database stops lif.** A database log that holds something can hold the only copy of recent tasks. When there is one in `.lif/` or under the shared git directory and the `lif.db` it belongs to is missing, lif stops and names the log, even when there is a database in the other of the two places. When `lif.db` is a symbolic link that leads nowhere, SQLite keeps the log beside the missing file where the link ends, through every link on the way. A log there stops lif in the same way, and so does a log beside `lif.db` itself.

A log that holds something beside a symbolic link at `lif.db` stops lif even when the database that the link leads to is there, because SQLite uses only the log beside that database. The one exception is a log beside the link that is itself a link to the log in use.

Going on would hide those tasks without a word. A relocation would delete a log beside the link, and a new database beside a log can cost the tasks in it. SQLite deletes the log when it makes the database file itself. It writes a write-ahead log into a database that was made whole elsewhere and put there, for which the log was not made.

**lif opens a database to write only when nothing in its write-ahead log would be lost.** SQLite passes over what it cannot read in the log, and the next write can overwrite it. When the last connection closes, and it can write, SQLite writes the log into the database and then empties or deletes the log. So lif first checks the database and its log without changing either. lif stops, says which of them is damaged, and leaves both as they are in three cases: the header of the log fails its checksum, the log holds a commit of its current round that SQLite would pass over and that can have been counted, or the two do not make a whole lif database.

An unfinished change at the end of the current round is not damage, because a killed writer leaves one. Neither are commits with the salts of an earlier round, which the database normally holds already. SQLite counts a commit in the index of the log (`lif.db-shm`) before it reports it as done, so a writer that is killed in between can leave one that nobody was told about. Once the next writer has written over its start, or when the writer was killed in the middle of its last frame in a later round, it looks like damage and is none.

lif goes on past one such commit, and no more, only when the index shows that SQLite never counted it: the index has counted every commit that SQLite can read, was not made again since this round began, and has counted nothing behind them. The first connection to a database makes the index again, also one that only reads. So lif looks at the index before it opens the database, and does not take this proof away from a later check by opening it only to look. Once lif opens such a database to use it, it empties the log at once, so that the log does not stay without its proof. Without the proof lif stops, also when nothing is lost, such as when another process made the index again.

Some losses lif does not tell from such a log, and goes on:

- The log was cut short, or its last commit lost its salts or its commit mark.
- The last commit is damaged, and the index never counted it although it was reported as done. SQLite does not force the index to disk, so after a power cut, or in a copy whose files are of different moments, it can be older than the log. A program in exclusive locking mode can leave it as it was.
- A commit was damaged, and another program used the database before lif looked. It wrote over the commits that SQLite passed over, or was the last to close the database and emptied the log. When the first commit was the damaged one, commits that it did not write over can have the salts of an earlier round, although the database does not hold them.

Going on with a damaged log would destroy what may be the only copy of recent tasks.

**A database that a relocation emptied is never taken for an empty board.** When the file marked as relocated is where lif would keep the board's database, under the shared git directory or, outside git, in `.lif/`, lif stops. It says that the file holds no tasks, and that they are in the database it was relocated to.

A new database there would hide that the tasks are somewhere else.

**A database that holds anything recorded is never passed over.** A linked worktree that git told the wrong checkout can start a second database under the shared git directory. When lif would use the database under the shared git directory and the one in `.lif/` holds a task, a group, or a direction, lif stops and names both, even when the one it would use holds nothing. A person chooses. lif does not merge them. When lif cannot read the one in `.lif/` to tell, it does not pass over it without a word. That includes one whose log is damaged, as the rule on the write-ahead log describes. From a place where git does not lead lif to both, lif cannot tell that there are two.

Going on would hide what was recorded without a word, and new tasks would be added to a board that lacks it.

## The lifecycle

**Derived answers read a state's kind, never its name.** State names belong to the project and differ between projects. Code that asks what is ready, what is in flight, or how far along a group is reads the kind.

A comparison against a state name works for the default config and fails for every project that renames a state.

**A state changes only through the move path.** The move path checks the move against the config and writes the log entry in the same transaction as the new state. When the config no longer defines the task's current state, the move path accepts a move to any state the config defines. The move path also refuses to start work on a task that waits: a move into a state of kind `active`, from a state of kind `open`, `done`, or `dropped`, while a dependency is unmet. A dependency is met only while the task waited on is in a state of kind `done`. A dropped task, or one whose state the config no longer defines, leaves it unmet. A task whose current state the config no longer defines is not checked for this.

A state written any other way skips these checks and leaves no record of how the task got there.

## Derived facts

**Readiness and group progress are computed when read and never stored.** Both depend on other records and on the config.

A stored copy goes stale when a dependency changes state, a task moves between groups, or the config changes a state's kind.

## The session hook

**With no board, the hook path prints nothing and exits 0.** The hook runs when an agent session starts, is cleared, or is compacted, in every project on the machine, including projects that do not use lif.

Any output there enters an unrelated session, and a failure there interrupts it. This is how [principle 6](principles.md#6-teaching-follows-presence) holds for the hook.

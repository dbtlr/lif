# lif glossary

lif tracks the tasks of one project and teaches agents that project's rules. These are the terms its commands, documents, and code use.

## The board

**Board**:
The tasks, groups, and direction of one project, together with the config that governs them. A clone has one board. An introduction may call lif itself a task board, as shorthand for a tool that keeps one.
_Avoid_: project, workspace, database

**Primary checkout**:
The checkout a clone was created with, as opposed to a worktree added to it later. The board's config lives there, in `.lif/`.
_Avoid_: main worktree, root checkout

**Shared git directory**:
The git directory that every worktree of a clone uses. The board's database lives there, in `lif/`, unless it was left in `.lif/` by a board made before its folder was a git repository.
_Avoid_: common dir, git folder

**Config**:
The file in which a project defines its ID prefix, lifecycle, group levels, and known tags.
_Avoid_: settings, schema

**ID prefix**:
The start of every task ID and group ID on a board.
_Avoid_: key, project key

## The lifecycle

**Lifecycle**:
The states a project defines and the moves it allows between them. A project has one lifecycle.
_Avoid_: workflow, pipeline

**State**:
A named stage of the lifecycle that a task is in. The project chooses the names.
_Avoid_: status, stage, column

**Kind**:
One of four fixed classes that every state declares: `open`, `active`, `done`, or `dropped`. lif defines the kinds, and they are the same in every project.
_Avoid_: category, type, state class

**Move**:
A change of a task from one state to another that the config allows. A task whose state the config no longer defines may move to any defined state.
_Avoid_: transition, status change

## Work

**Task**:
One piece of work with a state.
_Avoid_: ticket, issue, item

**Log**:
The record of a task's notes and moves, in the order they happened. Entries are added and never changed.
_Avoid_: history, annotations, comments

**Dependency**:
A statement that one task waits on another.
_Avoid_: blocker, prerequisite link

**Ready**:
An open task whose dependencies are all done.
_Avoid_: unblocked, available

**Tag**:
A flat label on a task. lif accepts a tag whether or not the config defines it.
_Avoid_: label, category

**Known tag**:
A tag that the config defines and explains.
_Avoid_: official tag, registered tag

## Structure

**Level**:
A named tier of grouping that the config defines, ordered from outermost to innermost. A project may define none.
_Avoid_: layer, tier, group type

**Group**:
A named container of one level that holds tasks and the groups of the level below it.
_Avoid_: folder, container, epic

**Finished group**:
A group with at least one task beneath it, nested groups included, where every one of those tasks has kind `done` or `dropped`. An empty group is not finished.
_Avoid_: closed group, completed group

**Direction**:
A short text that says where the project, or one group, is headed.
_Avoid_: roadmap, goal, next steps

## Teaching

**Guide**:
The text that teaches an agent to use a project's board. lif generates it from the config and the direction, and adds the rules it enforces in every project.
_Avoid_: skill, instructions, cheat sheet

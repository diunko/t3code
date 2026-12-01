# Machine setup (du-local)

Where T3 Code keeps its folders on my machines, and how to get the same layout on another laptop.
Running from source with `vp run dev` in the main checkout (not a worktree), so T3's home is
`~/.t3` and its state is in `~/.t3/dev`.

## Layout

| What                          | Real location                          | How T3 gets there                                  |
| ----------------------------- | -------------------------------------- | -------------------------------------------------- |
| Scratch (threads, no project) | `~/dvl/t3-scratch`                     | **Symlink** `~/.t3/scratch` -> `~/dvl/t3-scratch`  |
| Worktrees                     | `~/dvl/t3-worktrees/<project>/<name>`  | **Setting** Worktree location, no symlink          |
| Projects added by path        | `~/dvl/t3-projects/<name>`             | T3 stores the path you chose, no symlink           |
| Projects T3 creates itself    | `~/.t3/projects/<name>`                | T3's default, a normal folder                      |
| T3 state (database, settings) | `~/.t3/dev`                            | Default for dev in the main checkout               |

Why the differences: worktrees have a setting. Scratch and new projects do not: the server always
uses `<T3 home>/scratch` and `<T3 home>/projects`
(`apps/server/src/project/ManagedProjectFolders.ts`), so scratch is redirected with a symlink.

## Set up a new laptop

Do this with the T3 server **stopped**, before the first scratch thread.

1. Create the folders:

   ```bash
   mkdir -p ~/dvl/t3-scratch ~/dvl/t3-worktrees ~/dvl/t3-projects ~/.t3
   ```

2. Link scratch, unless something is already there:

   ```bash
   if [ -e ~/.t3/scratch ] || [ -L ~/.t3/scratch ]; then
     echo "~/.t3/scratch exists, not touching it:"; ls -ld ~/.t3/scratch
   else
     ln -s "$HOME/dvl/t3-scratch" ~/.t3/scratch
   fi
   ```

   If it is a real folder with threads in it, move its contents first. Existing threads record
   their paths, so check what depends on them before moving.

3. Start T3 Code, then set **Settings → Worktrees → Worktree location** to `~/dvl/t3-worktrees`.
   Use the UI. Do not edit `settings.json` while the server runs.

4. Create or clone projects under `~/dvl/t3-projects`, then add them to T3 by path. A project
   created inside T3 lands in `~/.t3/projects` instead.

   Optional: **Settings → Threads → Add project starts in** can point the folder picker at
   `~/dvl/t3-projects`. Not set on the first laptop.

## Check it

```bash
ls -ld ~/.t3/scratch                                   # -> ~/dvl/t3-scratch
grep -o '"worktreesDirectory"[^,}]*' ~/.t3/dev/settings.json
```

- Start a thread without a project: a folder appears in `~/dvl/t3-scratch`.
- Start a thread with **New worktree**: a folder appears in `~/dvl/t3-worktrees/<project>`.

## Good to know

- **Scratch has two spellings.** T3 says `~/.t3/scratch/...`. Claude resolves the link and works in
  `~/dvl/t3-scratch/...`, and stores its sessions under that real path. Links and labels in T3
  were tested and work.
- **Scratch needs T3's home outside a git repo.** Inside one, T3 turns scratch off.
- **Settings are per state folder.** An installed app uses `~/.t3/userdata`, so it needs its own
  Worktree location. Scratch and projects are shared, since they sit in `~/.t3` itself.
- **Moving a folder loses its Claude sessions.** Claude stores sessions by folder path
  (`~/.claude/projects/<path with / as ->`), so a moved project, or a different username or home
  folder, does not find the old ones.
- **This copies the layout, not the threads.** The database in `~/.t3/dev` stays on each machine.

## Not done

Linking `~/.t3/projects` to `~/dvl/t3-projects` would put projects created inside T3 there too. It
is untested. On a new laptop there is nothing to move. On the first laptop `ableton` lives in
`~/.t3/projects`, and moving it would change its recorded path and lose its Claude sessions.

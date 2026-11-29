# companion-module-sonos-speakers

## Getting started

Execute `yarn` command to install the dependencies.

The module can be built once with `yarn build`. This should be enough to get the module to be loadable by companion.

While developing the module, by using `yarn dev` the compiler will be run in watch mode to recompile the files on change.

Package the module with `yarn package`. Requires Node 26.

## Testing

Run the tests with `yarn test`, or `yarn test:watch` to re-run them while developing. `yarn test:coverage` also prints a coverage report. The tests use [Vitest](https://vitest.dev) and fake speakers, so they do not need a Sonos system. They live in `src/__tests__` and are not included in the built module.

## Changes

### v2.1.0

- Volume fade: Set Volume and Adjust Volume have a new **Fade time (seconds)** option, so the volume changes gradually over the time you choose. Leave it at 0 for the previous instant change, which is also what existing buttons keep doing. Starting another volume change on the same speaker stops a fade in progress, and so does a change made in the Sonos app or on the speaker, as long as the speaker's updates reach Companion. Speakers with a fixed volume (such as a Sonos Port) say so instead of trying to fade
- New **Create presets and variables for** setting. Choose a single speaker to only get its presets and variables, or leave it on All speakers. Actions can still target every speaker, so grouping keeps working. The list of speakers is filled in once the module has connected, so save the settings and reopen them to choose
- Album art on buttons: a new **Device album art** feedback shows the cover of what a speaker is playing as the button's picture, and each speaker has a new **Now playing** preset which uses it and toggles play/pause. Covers are downloaded once, scaled to the button and kept for a while. Only PNG and JPEG covers are shown
- Fix Load Stream URI taking a grouped speaker out of its group. The stream is now loaded on the group's coordinator
- Add a test suite (Vitest) covering the volume fade, the speaker filter, presets, variables, configuration, speaker state and the volume and Load Stream URI actions

### v2.0.2

- Cancel the per-speaker event subscriptions and their renewal timers when the connection settings are saved, so they no longer pile up
- Sleep timer: hide the Minutes field when Mode is Cancel
- Type all actions, feedbacks and variables from a module schema, and align the project files and tooling (Yarn 4, Husky, lint-staged, workflows) with the module template

### v2.0.1

- Pick the speaker from the Sonos speakers Companion discovers on the network (Bonjour), instead of having to enter an IP address. Manual IP entry is still available

### v2.0.0

- Update for Companion 5 (`@companion-module/base` 2.x), now running on Node 26
- Update `@svrooij/sonos` to 2.7, TypeScript 6, ESLint 10 and the current Companion module tooling
- Variables: `volume` is now a number (0-100) so it works in expressions; the old text form (e.g. `50%`) is available as `volume_text`
- New variables per device: `muted`, `state`, `track_title`, `track_artist`, `track_album`, `album_art`, `repeat`, `shuffle`, `is_coordinator`, `group_members`
- New playback actions: stop, seek (absolute and relative), repeat, shuffle, crossfade, play/clear/remove queue tracks, switch to queue, line-in and TV input
- New actions to play Sonos favourites and TuneIn radio stations (with a dropdown filled from the speakers), and a sleep timer
- New alarm actions: enable/disable and snooze
- New grouping actions: join group, leave group, party mode and transfer playback, plus group volume, adjust group volume and group mute
- New EQ and home theatre actions: bass, treble, loudness, balance, night mode, speech enhancement, subwoofer enable/gain, surround enable/levels/music mode, and volume ramp
- New feedbacks: repeat mode, shuffle, grouped and group coordinator
- Presets are now grouped per device (playback, volume, grouping), with next/previous/stop/repeat/shuffle/sleep presets, and presets for each favourite and radio station
- Status is now also read directly from the speakers every few seconds (configurable), so variables and feedbacks work even when the speakers' own updates cannot reach Companion. New optional setting to choose the network interface for speaker updates, and a `volume_fixed` variable (fixed-volume speakers report 100)
- Presets are registered after actions and feedbacks, so they no longer reference unknown definitions
- Many of these were inspired by [SoCo-CLI](https://github.com/avantrec/soco-cli). Subwoofer, surround, balance and alarm actions depend on the speaker model and have had little real-world testing
- Fix volume +/- presets not being tied to their device
- Fix copy-pasted error messages in actions, and report failures of the load stream action
- Show a bad config status when no discovery IP is set, and avoid stale connections when the config changes quickly

### v1.1.0

- Add action and feedback for mute state
- Update sonos library for improved compatibility
- Add action to load stream by url

### v1.0.0

- Update for Companion 3

### v0.2.0

- Update for improved instance_skel.checkFeedbacks signature

### v0.1.1

- fix build issues

import type { SonosDevice, SonosManager } from '@svrooij/sonos'
import { parseDuration } from './action-utils.js'
import { withTimeout } from './timeout.js'

export type RepeatState = 'off' | 'all' | 'one'

export interface PlayModeState {
	shuffle: boolean
	repeat: RepeatState
}

/** The subset of the library's track metadata used by this module */
export interface Track {
	Title?: string
	Artist?: string
	Album?: string
	AlbumArtUri?: string
}

/** How far through the track playing in a group is */
export interface TrackProgress {
	/** Seconds from the start of the track */
	position: number
	/** Seconds the track lasts */
	duration: number
	/** Seconds still to play */
	remaining: number
	/** From 0 at the start to 1 at the end */
	fraction: number
}

/** Where a speaker said the track was, and when */
interface TrackPosition {
	seconds: number
	duration: number
	/** When `seconds` was true */
	readAt: number
	/** Whether the track was playing from `readAt` on. Not known when it was not said, and then taken from the first look. */
	playing: boolean | undefined
}

/** After this many readings in a row which failed, the last position is no longer trusted */
const MAX_MISSED_POSITION_READS = 2

/** How long a speaker is given to answer a request for its status */
const READ_TIMEOUT_MS = 10_000

/** State read directly from a speaker, used when it has not been delivered by an event (yet) */
interface PolledDeviceState {
	volume?: number
	muted?: boolean
	fixedVolume?: boolean
	transportState?: string
	playMode?: string
	trackUri?: string
}

/**
 * The state of the speakers.
 * Values pushed by speaker events are preferred, and values read by polling fill the gaps.
 * Events can fail to arrive (firewalls, multiple network interfaces), so polling keeps the module working then.
 */
export class DeviceStateStore {
	private readonly polled = new Map<string, PolledDeviceState>()
	private readonly tracks = new Map<string, Track>()
	private readonly polledAt = new Map<string, number>()
	private readonly eventAt = new Map<string, number>()
	private readonly positions = new Map<string, TrackPosition>()
	private readonly missedReads = new Map<string, number>()

	public clear(): void {
		this.polled.clear()
		this.tracks.clear()
		this.polledAt.clear()
		this.eventAt.clear()
		this.positions.clear()
		this.missedReads.clear()
	}

	/** Record where the track playing on a coordinator is, as just read from it */
	public setPosition(uuid: string, seconds: number, duration: number, playing?: boolean): void {
		this.positions.set(uuid, { seconds, duration, readAt: Date.now(), playing })
		this.missedReads.delete(uuid)
	}

	/** Forget the position, for when the track has no length or the position can no longer be known */
	public forgetPosition(uuid: string): void {
		this.positions.delete(uuid)
		this.missedReads.delete(uuid)
	}

	/**
	 * A reading of the position did not work. The last position is kept, as the speaker may only have been slow,
	 * but not after several in a row, as it would then be worked out from a position which is long out of date.
	 */
	public missPosition(uuid: string): void {
		if (!this.positions.has(uuid)) return
		const missed = (this.missedReads.get(uuid) ?? 0) + 1
		if (missed >= MAX_MISSED_POSITION_READS) this.forgetPosition(uuid)
		else this.missedReads.set(uuid, missed)
	}

	/**
	 * How far through its track the group the device is in has got.
	 * Speakers do not report the position as it moves, so it is read now and then, and worked out in between
	 * while the track is playing. Unknown for a track with no length, such as a radio stream.
	 */
	public progress(device: SonosDevice): TrackProgress | undefined {
		const coordinator = device.Coordinator
		const known = this.positions.get(coordinator.Uuid)
		if (!known || !(known.duration > 0)) return undefined

		const now = Date.now()
		const playing = this.transportState(device) === 'PLAYING'
		// The position is worked out from how the track has been going since it was last pinned down. If it was not
		// said, it is taken to have been going as it is now.
		const wasPlaying = known.playing ?? playing
		const position = Math.min(known.duration, known.seconds + (wasPlaying ? (now - known.readAt) / 1000 : 0))

		// When playing starts or stops it is pinned down again, at the position it has just got to. Otherwise
		// pausing would take it back to where it was last read, and playing again would count the time paused.
		if (known.playing !== playing) {
			this.positions.set(coordinator.Uuid, { ...known, seconds: position, readAt: now, playing })
		}
		return {
			position,
			duration: known.duration,
			remaining: known.duration - position,
			fraction: position / known.duration,
		}
	}

	public setTrack(uuid: string, track: Track | undefined): void {
		if (track) this.tracks.set(uuid, track)
		else this.tracks.delete(uuid)
	}

	/** The track playing in the group the device is in, as stored for the group coordinator */
	public track(device: SonosDevice): Track | undefined {
		return this.tracks.get(device.Coordinator.Uuid)
	}

	/** Store newly polled state, returns true when it differs from what was known before */
	public setPolled(uuid: string, state: PolledDeviceState): boolean {
		this.polledAt.set(uuid, Date.now())
		const changed = JSON.stringify(this.polled.get(uuid)) !== JSON.stringify(state)
		this.polled.set(uuid, state)
		return changed
	}

	/** Record that a speaker event has just updated the state of the device */
	public noteEvent(uuid: string, kind: 'transport' | 'rendering'): void {
		this.eventAt.set(`${uuid}:${kind}`, Date.now())
	}

	/**
	 * Whether the value cached from speaker events is at least as recent as the polled value.
	 * If events stop arriving, the polled value takes over rather than the cache going stale.
	 */
	private eventIsFresher(uuid: string, kind: 'transport' | 'rendering'): boolean {
		return (this.eventAt.get(`${uuid}:${kind}`) ?? 0) >= (this.polledAt.get(uuid) ?? 0)
	}

	private pick<T>(
		uuid: string,
		kind: 'transport' | 'rendering',
		fromEvents: T | undefined,
		polled: T | undefined,
	): T | undefined {
		if (polled === undefined) return fromEvents
		if (fromEvents === undefined) return polled
		return this.eventIsFresher(uuid, kind) ? fromEvents : polled
	}

	public volume(device: SonosDevice): number | undefined {
		const polled = this.polled.get(device.Uuid)
		// Speakers with a fixed volume (Connect, Port) always output at full volume
		if (polled?.fixedVolume) return 100
		return this.pick(device.Uuid, 'rendering', device.Volume, polled?.volume)
	}

	public isFixedVolume(device: SonosDevice): boolean {
		return this.polled.get(device.Uuid)?.fixedVolume ?? false
	}

	public muted(device: SonosDevice): boolean | undefined {
		return this.pick(device.Uuid, 'rendering', device.Muted, this.polled.get(device.Uuid)?.muted)
	}

	/** The transport state of the group the device is in, eg PLAYING */
	public transportState(device: SonosDevice): string | undefined {
		const coordinator = device.Coordinator
		const state: string | undefined = coordinator.CurrentTransportState
		return this.pick(coordinator.Uuid, 'transport', state, this.polled.get(coordinator.Uuid)?.transportState)
	}

	public trackUri(device: SonosDevice): string | undefined {
		const coordinator = device.Coordinator
		return this.pick(
			coordinator.Uuid,
			'transport',
			coordinator.CurrentTrackUri,
			this.polled.get(coordinator.Uuid)?.trackUri,
		)
	}

	/** Shuffle and repeat state, from the play mode of the group the device is in */
	public playMode(device: SonosDevice): PlayModeState | undefined {
		const coordinator = device.Coordinator
		const mode = this.pick<string>(
			coordinator.Uuid,
			'transport',
			coordinator.CurrentPlayMode,
			this.polled.get(coordinator.Uuid)?.playMode,
		)
		if (!mode) return undefined

		const shuffle = mode.startsWith('SHUFFLE')
		let repeat: RepeatState = 'off'
		if (mode === 'REPEAT_ALL' || mode === 'SHUFFLE') repeat = 'all'
		if (mode === 'REPEAT_ONE' || mode === 'SHUFFLE_REPEAT_ONE') repeat = 'one'
		return { shuffle, repeat }
	}
}

/** The speakers to create presets and variables for: just the one with the uuid `only`, or all of them */
export function selectDevices(manager: SonosManager, only: string | undefined): SonosDevice[] {
	return only ? manager.Devices.filter((d) => d.Uuid === only) : manager.Devices
}

/** All the speakers which are in the same group as the device (including the device itself) */
export function getGroupMembers(manager: SonosManager, device: SonosDevice): SonosDevice[] {
	const coordinatorUuid = device.Coordinator.Uuid
	return manager.Devices.filter((d) => d.Coordinator.Uuid === coordinatorUuid)
}

function isTrack(value: unknown): value is Track {
	return typeof value === 'object' && value !== null
}

/**
 * Note where the track playing on a coordinator is, from what the speaker said. A track with no length has no
 * position, so any is forgotten. A reading which failed is a different matter, see `missPosition`.
 */
function recordPosition(
	state: DeviceStateStore,
	device: SonosDevice,
	info: { TrackDuration?: string; RelTime?: string } | undefined,
): void {
	const duration = parseDuration(String(info?.TrackDuration ?? ''))
	if (duration > 0) {
		const playing = state.transportState(device) === 'PLAYING'
		state.setPosition(device.Uuid, parseDuration(String(info?.RelTime ?? '')), duration, playing)
	} else {
		state.forgetPosition(device.Uuid)
	}
}

/** Read only where the track is, for the speakers which are the coordinator of a group */
export async function pollPositions(manager: SonosManager, state: DeviceStateStore): Promise<void> {
	await Promise.all(
		manager.Devices.map(async (device) => {
			if (!device.IsCoordinator) {
				state.forgetPosition(device.Uuid)
				return
			}
			try {
				recordPosition(state, device, await withTimeout(device.AVTransportService.GetPositionInfo(), READ_TIMEOUT_MS))
			} catch {
				state.missPosition(device.Uuid)
			}
		}),
	)
}

export interface PollResult {
	/** Something is different from what was known before */
	changed: boolean
	/** At least one speaker answered. False when none could be reached, and when there are no speakers. */
	answered: boolean
}

/** Read the state of every speaker directly */
export async function pollDevices(manager: SonosManager, state: DeviceStateStore): Promise<PollResult> {
	let changed = false
	let answered = false

	await Promise.all(
		manager.Devices.map(async (device) => {
			const transport = device.Coordinator.AVTransportService
			const rendering = device.RenderingControlService
			const isCoordinator = device.IsCoordinator

			const read = async <T>(request: Promise<T>): Promise<T> => withTimeout(request, READ_TIMEOUT_MS)
			const [info, settings, position, volume, mute, fixed] = await Promise.allSettled([
				isCoordinator ? read(transport.GetTransportInfo()) : undefined,
				isCoordinator ? read(transport.GetTransportSettings()) : undefined,
				isCoordinator ? read(transport.GetPositionInfo()) : undefined,
				read(rendering.GetVolume({ InstanceID: 0, Channel: 'Master' })),
				read(rendering.GetMute({ InstanceID: 0, Channel: 'Master' })),
				read(rendering.GetOutputFixed()),
			])
			// The transport requests of a group member go to the coordinator, so only these say whether this speaker answered
			if ([volume, mute, fixed].some((r) => r.status === 'fulfilled')) answered = true
			const value = <T>(r: PromiseSettledResult<T>): T | undefined => (r.status === 'fulfilled' ? r.value : undefined)

			const positionInfo = value(position)
			const next: PolledDeviceState = {
				volume: value(volume)?.CurrentVolume,
				muted: value(mute)?.CurrentMute,
				fixedVolume: value(fixed)?.CurrentFixed,
				transportState: value(info)?.CurrentTransportState,
				playMode: value(settings)?.PlayMode,
				trackUri: positionInfo?.TrackURI,
			}
			if (state.setPolled(device.Uuid, next)) changed = true

			// This is not part of what is compared to see whether anything changed, as it changes all the time
			if (!isCoordinator) state.forgetPosition(device.Uuid)
			else if (position.status === 'fulfilled') recordPosition(state, device, position.value)
			else state.missPosition(device.Uuid)

			if (isCoordinator && positionInfo) {
				const meta: unknown = positionInfo.TrackMetaData
				const before = JSON.stringify(state.track(device))
				state.setTrack(device.Uuid, isTrack(meta) ? meta : undefined)
				if (before !== JSON.stringify(state.track(device))) changed = true
			}
		}),
	)

	return { changed, answered }
}

import { SonosDevice, SonosEventListener, SonosEvents, SonosManager } from '@svrooij/sonos'
import type { SonosContext } from './sonos-context.js'
import { GetActionsList } from './actions.js'
import {
	type DeviceConfig,
	type SpeakerChoice,
	DEFAULT_POLL_INTERVAL,
	GetConfigFields,
	GetListenerChoices,
	LISTENER_AUTO,
	NormalizeControlOnly,
	ResolveSpeaker,
} from './config.js'
import { DeviceStateStore, pollDevices, pollPositions, selectDevices, type Track } from './device-state.js'
import { FeedbackId, GetFeedbacksList } from './feedback.js'
import { GetPresetsList } from './presets.js'
import { AlbumArtService } from './album-art.js'
import { ProgressViewStore } from './progress-view.js'
import { withTimeout } from './timeout.js'
import { InitVariables, updateProgressVariables, updateVariables } from './variables.js'
import { VolumeFader } from './volume-fade.js'
import { InstanceBase, InstanceStatus, type SomeCompanionConfigField } from '@companion-module/base'
import type { ModuleTypes } from './types.js'
import type { LibTrack } from './sonos-context.js'

export { UpgradeScripts } from './upgrades.js'

/**
 * The feedbacks to recheck when a speaker joins or leaves a group. Besides the grouping itself, the track,
 * play state and play mode of a speaker are read from its group's coordinator, so they come from another speaker.
 */
const GROUP_CHANGE_FEEDBACKS = [
	FeedbackId.Grouped,
	FeedbackId.Coordinator,
	FeedbackId.Playing,
	FeedbackId.Paused,
	FeedbackId.Stopped,
	FeedbackId.Repeat,
	FeedbackId.Shuffle,
	FeedbackId.AlbumArt,
	FeedbackId.TrackInfo,
] as const

/** How long to wait after a change before the speakers are read again, so that a burst of changes is read once */
const POLL_SOON_DELAY_MS = 300
/** How often the progress of the tracks which are playing is moved on */
const PROGRESS_INTERVAL_MS = 1000

/** How long connecting to the speaker is given before it counts as failed */
const CONNECT_TIMEOUT_MS = 30_000
/** How long to wait before connecting again. Each failure in a row waits this much longer, up to the maximum. */
const RECONNECT_STEP_MS = 10_000
const RECONNECT_MAX_MS = 30_000
/** After this many readings in a row which no speaker answered, the connection is reported as failed */
const MAX_UNANSWERED_POLLS = 2

/** The event listener address which was detected automatically */
let autoListenerHost: string | undefined

export default class ControllerInstance extends InstanceBase<ModuleTypes> {
	private manager = new SonosManager()
	private context: SonosContext | undefined
	/** What is known about the speakers. A new one is made for every connection, so a reading which is still going
	 * on from the last connection can only write into the old one. */
	private state = new DeviceStateStore()
	private pollTimer: NodeJS.Timeout | undefined
	/** Moves the progress of the tracks on, as the speakers do not report it as it changes */
	private progressTimer: NodeJS.Timeout | undefined
	/** Waits a moment after a change, so that several are dealt with by one reading of the speakers */
	private pollSoonTimer: NodeJS.Timeout | undefined
	/** The connection which is reading the speakers right now, if any */
	private pollingGeneration: number | undefined
	/** Set when something changed during a reading, which that reading may not have seen. It is then repeated. */
	private pollAgain: { positionsOnly: boolean } | undefined
	/** Connects again after connecting has failed */
	private reconnectTimer: NodeJS.Timeout | undefined
	/** How many times connecting has failed in a row */
	private failedConnects = 0
	/** How many readings in a row no speaker has answered */
	private unansweredPolls = 0
	private readonly reportedSubscriptionErrors = new Set<string>()
	/** Uuid of the only speaker to create presets and variables for, undefined for all speakers */
	private controlOnly: string | undefined
	/** The speakers found by the last connection, to choose from in the settings */
	private knownSpeakers: SpeakerChoice[] = []
	/** The speaker chosen in the settings, kept in the list even while it cannot be found */
	private configuredSpeaker: string | undefined
	/** Incremented on every (re)initialisation so stale async results can be ignored */
	private generation = 0

	/**
	 * Main initialization function called once the module
	 * is OK to start doing things.
	 */
	public async init(config: DeviceConfig): Promise<void> {
		// Discovery can take a while, so connect in the background instead of delaying the startup of the module
		this.startConnecting(config)
	}

	/**
	 * Process an updated configuration array.
	 */
	public async configUpdated(config: DeviceConfig): Promise<void> {
		this.startConnecting(config)
	}

	private startConnecting(config: DeviceConfig): void {
		// Asked for by the user, so earlier failures do not count towards how long to wait
		this.failedConnects = 0
		this.runConnect(config)
	}

	private runConnect(config: DeviceConfig): void {
		this.connect(config).catch((e) => {
			this.log('error', `Failed to connect: ${e}`)
			this.updateStatus(InstanceStatus.UnknownError, `Failed to connect: ${e}`)
		})
	}

	private async connect(config: DeviceConfig): Promise<void> {
		const generation = ++this.generation

		this.updateStatus(InstanceStatus.Connecting)

		this.stopManager()
		this.state = new DeviceStateStore()
		this.reportedSubscriptionErrors.clear()
		this.context = undefined
		this.unansweredPolls = 0
		// Use a fresh manager, so event handlers of the previous one cannot fire into the new state
		this.manager = new SonosManager()
		const manager = this.manager

		// Remember the choice straight away, so the settings keep showing it when connecting fails
		this.configuredSpeaker = NormalizeControlOnly(config.controlOnly)

		this.applyListenerHost(config.listenerHost)

		const speaker = ResolveSpeaker(config)
		if (!speaker) {
			this.updateStatus(InstanceStatus.BadConfig, 'No speaker selected and no discovery IP configured')
			return
		}

		// Set once this attempt has been given up on, as the library may still finish connecting afterwards
		let abandoned = false
		try {
			const initialised = manager.InitializeFromDevice(speaker.host, speaker.port)
			initialised.then(
				() => {
					if (abandoned) manager.CancelSubscription()
				},
				() => {},
			)
			await withTimeout(initialised, CONNECT_TIMEOUT_MS)
			// Throws when the speaker listed no speakers, which can happen while it is still starting up
			void manager.Devices
		} catch (e) {
			abandoned = true
			if (generation !== this.generation) return

			this.stopManager()
			this.updateStatus(InstanceStatus.ConnectionFailure, `Load manager failed: ${e}`)
			this.scheduleReconnect(config, generation)
			return
		}
		if (generation !== this.generation) {
			// A newer configUpdated/destroy happened while we were connecting
			try {
				manager.CancelSubscription()
			} catch {
				// Ignore
			}
			return
		}

		this.failedConnects = 0
		this.updateStatus(InstanceStatus.Ok)

		// Read the current state of the speakers, as events only report changes
		await pollDevices(manager, this.state).catch((e) => this.log('warn', `Failed to read speaker status: ${e}`))
		if (generation !== this.generation) return

		this.knownSpeakers = manager.Devices.map((d) => ({ id: d.Uuid, label: d.Name }))
		this.controlOnly = this.resolveControlOnly(manager)

		manager.Devices.forEach((d) => this.subscribeEvents(d, generation))
		const listener = SonosEventListener.DefaultInstance.GetStatus()
		this.log('info', `Listening for speaker updates on ${listener.host}:${listener.port}`)

		const ctx: SonosContext = {
			manager,
			state: this.state,
			controlOnly: this.controlOnly,
			art: new AlbumArtService(undefined, {
				log: (message) => this.log('debug', message),
				// Covers of the tracks the speakers play are served by the speakers themselves
				trustedHosts: () => manager.Devices.map((d) => d.Host).filter((host): host is string => Boolean(host)),
			}),
			fader: new VolumeFader(),
			progressView: new ProgressViewStore(),
			redrawProgress: () => this.checkFeedbacks(FeedbackId.Progress),
			favourites: [],
			radioStations: [],
			alarms: [],
			refresh: async () => {
				if (generation !== this.generation) return
				await this.loadLists(ctx)
				if (generation !== this.generation) return
				this.setActionDefinitions(GetActionsList(ctx))
				this.setPresetDefinitions(...GetPresetsList(ctx))
			},
		}
		this.context = ctx
		await this.loadLists(ctx)
		if (generation !== this.generation) return

		InitVariables(this, manager, this.state, this.controlOnly)
		// Presets reference actions and feedbacks, so those need to be defined first
		this.setActionDefinitions(GetActionsList(ctx))
		this.setFeedbackDefinitions(GetFeedbacksList(ctx))
		this.setPresetDefinitions(...GetPresetsList(ctx))

		this.checkAllFeedbacks()
		this.startPolling(config.pollInterval ?? DEFAULT_POLL_INTERVAL, generation)
		this.startProgressTimer(generation)
	}

	/** Try connecting again later, as the speaker may have been switched off or still starting up */
	private scheduleReconnect(config: DeviceConfig, generation: number): void {
		const delay = Math.min(RECONNECT_STEP_MS * ++this.failedConnects, RECONNECT_MAX_MS)
		this.log('debug', `Connecting again in ${delay / 1000} seconds`)
		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = undefined
			if (generation === this.generation) this.runConnect(config)
		}, delay)
	}

	/** Report when the speakers stop answering, and when they answer again */
	private noteAnswered(answered: boolean): void {
		if (answered) {
			if (this.unansweredPolls >= MAX_UNANSWERED_POLLS) this.updateStatus(InstanceStatus.Ok)
			this.unansweredPolls = 0
		} else if (++this.unansweredPolls === MAX_UNANSWERED_POLLS) {
			this.updateStatus(InstanceStatus.ConnectionFailure, 'No speaker is answering')
		}
	}

	/** Choose the network interface the speakers send their updates to. The listener is shared by the whole process. */
	private applyListenerHost(selected: string | undefined): void {
		const listener = SonosEventListener.DefaultInstance
		// Remember the automatically detected address before it is overridden, to go back to it
		autoListenerHost ??= listener.GetStatus().host

		let host = autoListenerHost
		if (selected && selected !== LISTENER_AUTO) {
			if (GetListenerChoices().some((c) => c.id === selected)) {
				host = selected
			} else {
				this.log('warn', `Network interface ${selected} no longer exists, detecting it automatically`)
			}
		}
		listener.UpdateSettings({ host })
	}

	private startPolling(intervalSeconds: number, generation: number): void {
		if (!(intervalSeconds > 0)) return

		this.pollTimer = setInterval(() => this.poll(generation), intervalSeconds * 1000)
	}

	/**
	 * Read the status of the speakers, or only where their tracks are. If that is already being done, nothing
	 * more is started, but a reading asked for because something changed (`catchUp`) is done again afterwards,
	 * as the reading which is under way may have been taken before the change.
	 */
	private poll(generation: number, options: { catchUp?: boolean; positionsOnly?: boolean } = {}): void {
		if (generation !== this.generation) return
		const positionsOnly = options.positionsOnly ?? false
		if (this.pollingGeneration === generation) {
			if (options.catchUp) this.pollAgain = { positionsOnly }
			return
		}
		this.pollingGeneration = generation
		// Whether a progress is being shown now, as a reading may find that there is none any more
		const hadProgress = this.hasProgress()

		// Only a full reading says whether the speakers are answering, as that is the regular one
		const reading = positionsOnly
			? pollPositions(this.manager, this.state).then(() => ({ changed: false, answered: undefined }))
			: pollDevices(this.manager, this.state)
		reading
			.then(({ changed, answered }) => {
				if (generation !== this.generation) return
				if (answered !== undefined) this.noteAnswered(answered)
				if (changed) {
					updateVariables(this, this.manager, this.state, this.controlOnly)
					this.checkAllFeedbacks()
				} else if (hadProgress || this.hasProgress()) {
					// Nothing else changed, but the position may have, such as when the track is moved in the Sonos app,
					// or it may be unknown now, which the buttons and variables should be told
					updateProgressVariables(this, this.manager, this.state, this.controlOnly)
					this.checkFeedbacks(FeedbackId.Progress)
				}
			})
			.catch((e) => this.log('debug', `Failed to read speaker status: ${e}`))
			.finally(() => {
				if (this.pollingGeneration === generation) this.pollingGeneration = undefined
				const again = this.pollAgain
				this.pollAgain = undefined
				if (again && generation === this.generation) this.poll(generation, { catchUp: true, ...again })
			})
	}

	/**
	 * Read the speakers shortly, rather than at the next regular reading. The position in the track is not
	 * reported by the speakers, so after the track or the play state changes it is read again at once.
	 * Only the position is read, which is one request for each group, as the speakers say everything else
	 * themselves, when they can, or it is read at the next regular reading.
	 */
	private pollSoon(generation: number): void {
		if (this.pollSoonTimer) return
		this.pollSoonTimer = setTimeout(() => {
			this.pollSoonTimer = undefined
			this.poll(generation, { catchUp: true, positionsOnly: true })
		}, POLL_SOON_DELAY_MS)
	}

	/** Whether the position in the track is known for any of the speakers which are shown */
	private hasProgress(): boolean {
		return selectDevices(this.manager, this.controlOnly).some((d) => this.state.progress(d) !== undefined)
	}

	/** Every second, move on the progress of the tracks which are playing, so the time left and bars keep up */
	private startProgressTimer(generation: number): void {
		this.progressTimer = setInterval(() => {
			if (generation !== this.generation) return
			const playing = selectDevices(this.manager, this.controlOnly).some(
				(d) => this.state.progress(d) !== undefined && this.state.transportState(d) === 'PLAYING',
			)
			if (!playing) return

			updateProgressVariables(this, this.manager, this.state, this.controlOnly, true)
			this.checkFeedbacks(FeedbackId.Progress)
		}, PROGRESS_INTERVAL_MS)
	}

	/** Load the favourites, radio stations and alarms. Failing to load these should not stop the module working. */
	private async loadLists(ctx: SonosContext): Promise<void> {
		const device = ctx.manager.Devices[0]
		if (!device) return

		const asTracks = (result: { Result: unknown }): LibTrack[] => (Array.isArray(result.Result) ? result.Result : [])

		const [favourites, stations, alarms] = await Promise.allSettled([
			device.GetFavorites(),
			device.GetFavoriteRadioStations(),
			device.AlarmClockService.ListAndParseAlarms(),
		])
		if (favourites.status === 'fulfilled') ctx.favourites = asTracks(favourites.value)
		else this.log('warn', `Failed to load favourites: ${favourites.reason}`)
		if (stations.status === 'fulfilled') ctx.radioStations = asTracks(stations.value)
		else this.log('warn', `Failed to load radio stations: ${stations.reason}`)
		if (alarms.status === 'fulfilled') ctx.alarms = alarms.value
		else this.log('warn', `Failed to load alarms: ${alarms.reason}`)
	}

	/**
	 * Creates the configuration fields for web config.
	 */
	public getConfigFields(): SomeCompanionConfigField[] {
		const speakers = [...this.knownSpeakers]
		// Keep the saved choice in the list while that speaker is offline, so opening the settings does not lose it
		if (this.configuredSpeaker && !speakers.some((s) => s.id === this.configuredSpeaker)) {
			speakers.push({ id: this.configuredSpeaker, label: `${this.configuredSpeaker} (not found)` })
		}
		return GetConfigFields(speakers)
	}

	/** The speaker to restrict presets and variables to, or undefined when set to all speakers or it cannot be found */
	private resolveControlOnly(manager: SonosManager): string | undefined {
		const selected = this.configuredSpeaker
		if (!selected) return undefined
		if (manager.Devices.some((d) => d.Uuid === selected)) return selected

		this.log('warn', `The selected speaker ${selected} was not found, so all speakers are shown`)
		return undefined
	}

	/**
	 * Clean up the instance before it is destroyed.
	 */
	public async destroy(): Promise<void> {
		this.generation++
		this.stopManager()
	}

	private stopManager(): void {
		// A fade which is still running would carry on sending volumes to the speakers after the connection is closed
		this.context?.fader.cancelAll()
		if (this.pollTimer) {
			clearInterval(this.pollTimer)
			this.pollTimer = undefined
		}
		if (this.progressTimer) {
			clearInterval(this.progressTimer)
			this.progressTimer = undefined
		}
		if (this.pollSoonTimer) {
			clearTimeout(this.pollSoonTimer)
			this.pollSoonTimer = undefined
		}
		if (this.reconnectTimer) {
			clearTimeout(this.reconnectTimer)
			this.reconnectTimer = undefined
		}
		this.pollAgain = undefined
		try {
			this.manager.CancelSubscription()
		} catch {
			// Ignore
		}
		try {
			// Remove the per-speaker listeners, so the library unsubscribes and clears its renewal timers
			for (const device of this.manager.Devices) device.CancelEvents()
		} catch {
			// No devices loaded yet
		}
	}

	private subscribeEvents(device: SonosDevice, generation: number): void {
		const refresh = (): void => updateVariables(this, this.manager, this.state, this.controlOnly)
		const onTransport = (): void => this.state.noteEvent(device.Uuid, 'transport')
		const onRendering = (): void => this.state.noteEvent(device.Uuid, 'rendering')

		device.Events.on(SonosEvents.CurrentTransportState, () => {
			onTransport()
			this.pollSoon(generation)
			// The art is dimmed while paused or stopped, and the progress only moves while playing
			this.checkFeedbacks(
				FeedbackId.Playing,
				FeedbackId.Paused,
				FeedbackId.Stopped,
				FeedbackId.AlbumArt,
				FeedbackId.Progress,
			)
			refresh()
		})
		device.Events.on(SonosEvents.GroupName, () => {
			if (this.context) this.setPresetDefinitions(...GetPresetsList(this.context))
			refresh()
			this.checkFeedbacks(...GROUP_CHANGE_FEEDBACKS)
		})
		device.Events.on(SonosEvents.Coordinator, () => {
			this.pollSoon(generation)
			refresh()
			this.checkFeedbacks(...GROUP_CHANGE_FEEDBACKS)
		})
		// Fired for any AVTransport change, which includes changes of the play mode (repeat and shuffle)
		device.Events.on(SonosEvents.AVTransport, () => {
			onTransport()
			refresh()
			this.checkFeedbacks(FeedbackId.Repeat, FeedbackId.Shuffle)
		})
		device.Events.on(SonosEvents.Volume, (volume: number) => {
			// A volume which a fade did not send was changed by something else, which the fade should give way to
			this.context?.fader.noteVolume(device, volume)
			onRendering()
			this.checkFeedbacks(FeedbackId.Volume)
			refresh()
		})
		device.Events.on(SonosEvents.Mute, () => {
			onRendering()
			this.checkFeedbacks(FeedbackId.Mute)
			refresh()
		})
		device.Events.on(SonosEvents.SubscriptionError, (e: unknown) => {
			// Only report each distinct problem once, as it would otherwise repeat on every retry
			const message = e instanceof Error ? e.message : String(e)
			if (this.reportedSubscriptionErrors.has(message)) return
			this.reportedSubscriptionErrors.add(message)
			this.log(
				'warn',
				`Speaker updates from ${device.Name} are not reaching Companion (${message}). The status is refreshed by polling instead. Check the firewall, or set the event listener IP in the module settings.`,
			)
		})
		device.Events.on(SonosEvents.CurrentTrackUri, () => {
			onTransport()
			this.pollSoon(generation)
			refresh()
		})
		device.Events.on(SonosEvents.CurrentTrackMetadata, (track: Track | string) => {
			onTransport()
			this.pollSoon(generation)
			this.state.setTrack(device.Uuid, typeof track === 'string' ? undefined : track)
			refresh()
			this.checkFeedbacks(FeedbackId.AlbumArt, FeedbackId.TrackInfo)
		})
	}
}

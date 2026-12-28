import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InstanceStatus } from '@companion-module/base'
import { SonosEvents } from '@svrooij/sonos'
import type { DeviceConfig } from '../config.js'
import { VolumeFader } from '../volume-fade.js'
import { fakeDevice, withMocks } from './helpers.js'

// Stand-ins for the Sonos library's network parts. The test decides which speakers "exist" and what connecting does.
const sonos = vi.hoisted(() => ({
	devices: [] as unknown[],
	managers: [] as { CancelSubscription: ReturnType<typeof vi.fn>; InitializeFromDevice: ReturnType<typeof vi.fn> }[],
	initResults: [] as Promise<boolean>[],
	initError: undefined as Error | undefined,
	listener: {
		GetStatus: () => ({ host: '192.168.1.10', port: 6329 }),
		UpdateSettings: undefined as unknown as ReturnType<typeof vi.fn>,
	},
}))

vi.mock('@svrooij/sonos', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@svrooij/sonos')>()
	sonos.listener.UpdateSettings = vi.fn()

	class FakeSonosManager {
		// Like the real manager, which throws when it has not found any speakers
		public get Devices() {
			if (sonos.devices.length === 0) throw new Error('No Devices available!')
			return sonos.devices
		}
		public readonly CancelSubscription = vi.fn()
		public readonly InitializeFromDevice = vi.fn(async (): Promise<boolean> => {
			if (sonos.initError) throw sonos.initError
			return sonos.initResults.shift() ?? true
		})

		public constructor() {
			sonos.managers.push(this)
		}
	}

	return { ...actual, SonosManager: FakeSonosManager, SonosEventListener: { DefaultInstance: sonos.listener } }
})

const { default: ControllerInstance } = await import('../main.js')

/** The manager made by the latest connection. The module also creates an unused one when it is constructed. */
const connectedManager = (): (typeof sonos.managers)[number] => sonos.managers[sonos.managers.length - 1]

/** How many managers were asked to connect to a speaker */
const connectionAttempts = (): number =>
	sonos.managers.filter((m) => m.InitializeFromDevice.mock.calls.length > 0).length

const resolved = (value: unknown): ReturnType<typeof vi.fn> => vi.fn().mockResolvedValue(value)

/** A speaker with everything the module reads while connecting and polling */
function sonosDevice(uuid: string, name: string, volume = 40) {
	return withMocks(fakeDevice(uuid, name, volume), {
		Events: new EventEmitter(),
		CancelEvents: vi.fn(),
		GetFavorites: resolved({ Result: [{ Title: 'Morning', TrackUri: 'x-sonosapi-stream:1' }] }),
		GetFavoriteRadioStations: resolved({ Result: [] }),
		AlarmClockService: { ListAndParseAlarms: resolved([]) },
		AVTransportService: {
			GetTransportInfo: resolved({ CurrentTransportState: 'PLAYING' }),
			GetTransportSettings: resolved({ PlayMode: 'NORMAL' }),
			GetPositionInfo: resolved({ TrackURI: 'x-file:song', TrackMetaData: { Title: 'Song' } }),
		},
		RenderingControlService: {
			GetVolume: resolved({ CurrentVolume: volume }),
			GetMute: resolved({ CurrentMute: false }),
			GetOutputFixed: resolved({ CurrentFixed: false }),
		},
	})
}

type TestDevice = ReturnType<typeof sonosDevice>

const instances: InstanceType<typeof ControllerInstance>[] = []

/** Create the module with a stand-in for the part of Companion it talks to, which records every call */
function createModule() {
	const calls = new Map<string, ReturnType<typeof vi.fn>>()
	const target = { id: 'sonos-test', label: 'sonos', _isInstanceContext: true }
	const context = new Proxy(target, {
		get(object, key) {
			if (typeof key !== 'string') return undefined
			if (key in object) return object[key as keyof typeof object]
			if (!calls.has(key)) calls.set(key, vi.fn())
			return calls.get(key)
		},
	})

	const instance = new ControllerInstance(context)
	instances.push(instance)
	const call = (name: string): ReturnType<typeof vi.fn> =>
		(context as unknown as Record<string, ReturnType<typeof vi.fn>>)[name]
	const log = vi.spyOn(instance, 'log')
	return { instance, call, log }
}

type Module = ReturnType<typeof createModule>

const config = (overrides: DeviceConfig = {}): DeviceConfig => ({ host: '10.0.0.5', pollInterval: 0, ...overrides })

/** Wait until connecting has finished and the actions, presets and variables are defined */
async function connected(module: Module): Promise<void> {
	await vi.waitFor(() => expect(module.call('checkAllFeedbacks')).toHaveBeenCalled())
}

async function start(devices: TestDevice[], overrides: DeviceConfig = {}): Promise<Module> {
	sonos.devices.push(...devices)
	const module = createModule()
	await module.instance.init(config(overrides))
	await connected(module)
	return module
}

const lastArg = (mock: ReturnType<typeof vi.fn>, index = 0): unknown => (mock.mock.lastCall as unknown[])[index]
const variableIds = (module: Module): string[] => Object.keys(lastArg(module.call('setVariableDefinitions')) as object)
const sectionIds = (module: Module): string[] =>
	(lastArg(module.call('setPresetDefinitions')) as { id: string }[]).map((section) => section.id)
const choiceIds = (module: Module): string[] =>
	(
		module.instance.getConfigFields().find((f) => f.id === 'controlOnly') as unknown as { choices: { id: string }[] }
	).choices.map((c) => c.id)

beforeEach(() => {
	sonos.devices.length = 0
	sonos.managers.length = 0
	sonos.initResults.length = 0
	sonos.initError = undefined
	sonos.listener.UpdateSettings.mockClear()
})

afterEach(async () => {
	await Promise.all(instances.splice(0).map(async (instance) => instance.destroy()))
	vi.useRealTimers()
})

describe('connecting', () => {
	it('connects to the speaker which was picked, on the control port, and reports OK', async () => {
		const module = await start([sonosDevice('A', 'Kitchen')], { bonjour_host: '10.0.0.7:1443', host: undefined })

		expect(connectedManager().InitializeFromDevice).toHaveBeenCalledWith('10.0.0.7', 1400)
		expect(module.call('updateStatus')).toHaveBeenCalledWith(InstanceStatus.Ok, null)
	})

	it('reports a bad config when there is no speaker to connect to', async () => {
		const module = createModule()
		await module.instance.init({ pollInterval: 0 })

		await vi.waitFor(() =>
			expect(module.call('updateStatus')).toHaveBeenCalledWith(
				InstanceStatus.BadConfig,
				expect.stringContaining('No speaker'),
			),
		)
		expect(connectionAttempts()).toBe(0)
	})

	it('reports a connection failure, and stops listening to the speakers', async () => {
		sonos.initError = new Error('unreachable')
		const module = createModule()
		await module.instance.init(config())

		await vi.waitFor(() =>
			expect(module.call('updateStatus')).toHaveBeenCalledWith(
				InstanceStatus.ConnectionFailure,
				'Load manager failed: Error: unreachable',
			),
		)
		expect(connectedManager().CancelSubscription).toHaveBeenCalled()
		expect(module.call('setActionDefinitions')).not.toHaveBeenCalled()
	})

	it('defines actions, feedbacks, presets and variables for every speaker', async () => {
		const module = await start([sonosDevice('A', 'Kitchen'), sonosDevice('B', 'Office')])

		expect(Object.keys(lastArg(module.call('setActionDefinitions')) as object)).toContain('volume')
		expect(Object.keys(lastArg(module.call('setFeedbackDefinitions')) as object)).toContain('playing')
		expect(sectionIds(module)).toEqual(expect.arrayContaining(['device_A', 'device_B', 'favourites']))
		expect(variableIds(module)).toEqual(expect.arrayContaining(['device.A.volume', 'device.B.volume']))
	})

	it('fills in the variables from the status read from the speakers', async () => {
		const module = await start([sonosDevice('A', 'Kitchen', 35)])

		const values = lastArg(module.call('setVariableValues')) as Record<string, unknown>
		expect(values['device.A.volume']).toBe(35)
		expect(values['device.A.state']).toBe('PLAYING')
		expect(values['device.A.track_title']).toBe('Song')
	})

	it('still works when the favourites cannot be loaded', async () => {
		const device = sonosDevice('A', 'Kitchen')
		device.GetFavorites.mockRejectedValue(new Error('no favourites'))
		const module = await start([device])

		expect(module.log).toHaveBeenCalledWith('warn', expect.stringContaining('Failed to load favourites'))
		expect(sectionIds(module)).toEqual(['device_A'])
	})
})

describe('when connecting fails', () => {
	/** Start the module against a speaker which cannot be reached, with the time controlled by the test */
	async function startUnreachable(): Promise<Module> {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
		sonos.initError = new Error('unreachable')
		const module = createModule()
		await module.instance.init(config())
		await vi.advanceTimersByTimeAsync(0)
		return module
	}

	it('tries again, waiting longer each time, up to 30 seconds', async () => {
		await startUnreachable()
		expect(connectionAttempts()).toBe(1)

		for (const [wait, attempts] of [
			[10_000, 2],
			[20_000, 3],
			[30_000, 4],
			[30_000, 5],
		]) {
			await vi.advanceTimersByTimeAsync(wait - 1)
			expect(connectionAttempts()).toBe(attempts - 1)
			await vi.advanceTimersByTimeAsync(1)
			expect(connectionAttempts()).toBe(attempts)
		}
	})

	it('connects once the speaker answers, and then stops trying', async () => {
		const module = await startUnreachable()

		sonos.initError = undefined
		sonos.devices.push(sonosDevice('A', 'Kitchen'))
		await vi.advanceTimersByTimeAsync(10_000)
		await connected(module)

		expect(module.call('updateStatus').mock.lastCall).toEqual([InstanceStatus.Ok, null])
		await vi.advanceTimersByTimeAsync(120_000)
		expect(connectionAttempts()).toBe(2)
	})

	it('also tries again when the speaker answers without listing any speakers', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
		const module = createModule()
		await module.instance.init(config())
		await vi.advanceTimersByTimeAsync(0)

		expect(module.call('updateStatus').mock.lastCall?.[0]).toBe(InstanceStatus.ConnectionFailure)
		await vi.advanceTimersByTimeAsync(10_000)
		expect(connectionAttempts()).toBe(2)
	})

	it('gives up on an attempt which gets no answer, and tries again', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
		let finishLate: (ok: boolean) => void = () => {}
		sonos.initResults.push(new Promise<boolean>((resolve) => (finishLate = resolve)))
		const module = createModule()
		await module.instance.init(config())
		const abandoned = connectedManager()

		await vi.advanceTimersByTimeAsync(30_000)
		expect(module.call('updateStatus').mock.lastCall?.[0]).toBe(InstanceStatus.ConnectionFailure)

		// The speaker answers after all, which must not leave the module listening through the abandoned manager
		abandoned.CancelSubscription.mockClear()
		finishLate(true)
		await vi.advanceTimersByTimeAsync(0)
		expect(abandoned.CancelSubscription).toHaveBeenCalled()

		await vi.advanceTimersByTimeAsync(10_000)
		expect(connectionAttempts()).toBe(2)
	})

	it('does not try again after the module is destroyed', async () => {
		const module = await startUnreachable()

		await module.instance.destroy()
		await vi.advanceTimersByTimeAsync(120_000)
		expect(connectionAttempts()).toBe(1)
	})

	it('starts again from the shortest wait when the settings are changed', async () => {
		const module = await startUnreachable()
		await vi.advanceTimersByTimeAsync(10_000)

		await module.instance.configUpdated(config({ host: '10.0.0.6' }))
		await vi.advanceTimersByTimeAsync(10_000)
		// Two from before, one for the new settings and one retry of those
		expect(connectionAttempts()).toBe(4)
	})
})

describe('losing the speakers after connecting', () => {
	/** Every request for the status of a speaker, to change how it answers */
	const statusRequests = (device: TestDevice): ReturnType<typeof vi.fn>[] => [
		device.AVTransportService.GetTransportInfo,
		device.AVTransportService.GetTransportSettings,
		device.AVTransportService.GetPositionInfo,
		device.RenderingControlService.GetVolume,
		device.RenderingControlService.GetMute,
		device.RenderingControlService.GetOutputFixed,
	]
	const refuse = (device: TestDevice): void => {
		for (const request of statusRequests(device)) request.mockRejectedValue(new Error('unreachable'))
	}
	const neverAnswer = (device: TestDevice): void => {
		for (const request of statusRequests(device)) request.mockReturnValue(new Promise(() => {}))
	}
	const status = (module: Module): unknown => module.call('updateStatus').mock.lastCall?.[0]

	async function startPolled(devices: TestDevice[]): Promise<Module> {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
		return start(devices, { pollInterval: 5 })
	}

	it('reports a connection failure after two readings in a row which no speaker answered', async () => {
		const device = sonosDevice('A', 'Kitchen')
		const module = await startPolled([device])
		refuse(device)

		await vi.advanceTimersByTimeAsync(5000)
		expect(status(module)).toBe(InstanceStatus.Ok)
		await vi.advanceTimersByTimeAsync(5000)
		expect(status(module)).toBe(InstanceStatus.ConnectionFailure)
	})

	it('reports it for speakers which never answer, rather than waiting for them', async () => {
		const device = sonosDevice('A', 'Kitchen')
		const module = await startPolled([device])
		neverAnswer(device)

		await vi.advanceTimersByTimeAsync(60_000)
		expect(status(module)).toBe(InstanceStatus.ConnectionFailure)
	})

	it('stays OK while any speaker answers', async () => {
		const gone = sonosDevice('A', 'Kitchen')
		const module = await startPolled([gone, sonosDevice('B', 'Office')])
		refuse(gone)

		await vi.advanceTimersByTimeAsync(30_000)
		expect(status(module)).toBe(InstanceStatus.Ok)
	})

	it('goes back to OK when a speaker answers again, saying each change once', async () => {
		const device = sonosDevice('A', 'Kitchen')
		const module = await startPolled([device])
		module.call('updateStatus').mockClear()
		refuse(device)
		await vi.advanceTimersByTimeAsync(30_000)

		device.RenderingControlService.GetVolume.mockResolvedValue({ CurrentVolume: 20 })
		await vi.advanceTimersByTimeAsync(15_000)

		expect(module.call('updateStatus').mock.calls.map(([state]) => state as unknown)).toEqual([
			InstanceStatus.ConnectionFailure,
			InstanceStatus.Ok,
		])
	})
})

describe('creating presets and variables for one speaker only', () => {
	const speakers = (): TestDevice[] => [sonosDevice('A', 'Kitchen'), sonosDevice('B', 'Office')]

	it('only defines the variables and presets of the chosen speaker', async () => {
		const module = await start(speakers(), { controlOnly: 'B' })

		expect(variableIds(module).every((id) => id.startsWith('device.B.'))).toBe(true)
		expect(sectionIds(module)).toEqual(['device_B', 'favourites'])
	})

	it('still lets actions target every speaker, so grouping works', async () => {
		const module = await start(speakers(), { controlOnly: 'B' })

		const actions = lastArg(module.call('setActionDefinitions')) as Record<
			string,
			{ options: { id: string; choices?: { id: string }[] }[] }
		>
		const join = actions['join_group'].options.find((option) => option.id === 'target')
		expect(join?.choices?.map((c) => c.id)).toEqual(['A', 'B'])
	})

	it('keeps to the chosen speaker when presets are refreshed after a group change', async () => {
		const devices = speakers()
		const module = await start(devices, { controlOnly: 'B' })

		devices[1].Events.emit(SonosEvents.GroupName)
		expect(sectionIds(module)).toEqual(['device_B', 'favourites'])
	})

	it('only updates the variables of the chosen speaker', async () => {
		const devices = speakers()
		const module = await start(devices, { controlOnly: 'B' })

		devices[1].Events.emit(SonosEvents.Volume)
		const values = lastArg(module.call('setVariableValues')) as Record<string, unknown>
		expect(Object.keys(values).every((id) => id.startsWith('device.B.'))).toBe(true)
	})

	it('shows every speaker, and says so, when the chosen speaker cannot be found', async () => {
		const module = await start(speakers(), { controlOnly: 'gone' })

		expect(module.log).toHaveBeenCalledWith('warn', expect.stringContaining('was not found'))
		expect(sectionIds(module)).toEqual(expect.arrayContaining(['device_A', 'device_B']))
	})

	it('shows every speaker when set to all speakers', async () => {
		const module = await start(speakers(), { controlOnly: 'all' })
		expect(variableIds(module)).toEqual(expect.arrayContaining(['device.A.volume', 'device.B.volume']))
	})
})

describe('settings', () => {
	it('only offers all speakers before the module has connected', () => {
		expect(choiceIds(createModule())).toEqual(['all'])
	})

	it('offers the speakers which were found once connected', async () => {
		const module = await start([sonosDevice('A', 'Kitchen'), sonosDevice('B', 'Office')])
		expect(choiceIds(module)).toEqual(['all', 'A', 'B'])
	})

	it('keeps a saved speaker in the list while it is offline', async () => {
		const module = await start([sonosDevice('A', 'Kitchen')], { controlOnly: 'Z' })

		expect(choiceIds(module)).toEqual(['all', 'A', 'Z'])
		const field = module.instance.getConfigFields().find((f) => f.id === 'controlOnly') as unknown as {
			choices: { id: string; label: string }[]
		}
		expect(field.choices.at(-1)?.label).toContain('not found')
	})

	it('keeps the saved speaker in the list even when connecting fails', async () => {
		sonos.initError = new Error('unreachable')
		const module = createModule()
		await module.instance.init(config({ controlOnly: 'B' }))
		await vi.waitFor(() =>
			expect(module.call('updateStatus')).toHaveBeenCalledWith(InstanceStatus.ConnectionFailure, expect.anything()),
		)

		expect(choiceIds(module)).toContain('B')
	})
})

describe('changing the settings', () => {
	it('connects again with a fresh manager and ignores a connection which was replaced while it was still starting', async () => {
		let finishFirst: (ok: boolean) => void = () => {}
		sonos.initResults.push(new Promise<boolean>((resolve) => (finishFirst = resolve)))
		sonos.devices.push(sonosDevice('A', 'Kitchen'))

		const module = createModule()
		await module.instance.init(config())
		await module.instance.configUpdated(config({ host: '10.0.0.6' }))
		await connected(module)
		expect(connectionAttempts()).toBe(2)

		finishFirst(true)
		await new Promise((resolve) => setTimeout(resolve, 20))

		// Only the second connection went on to define anything
		expect(module.call('setActionDefinitions')).toHaveBeenCalledTimes(1)
		expect(module.call('updateStatus').mock.lastCall).toEqual([InstanceStatus.Ok, null])
	})
})

describe('a volume fade which is under way', () => {
	/** Start a fade down from 40 on a connected module, with the time controlled by the test, and let it send some steps */
	async function startFade() {
		const device = sonosDevice('A', 'Kitchen', 40)
		const module = await start([device])
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

		const actions = lastArg(module.call('setActionDefinitions')) as Record<
			string,
			{ callback: (event: unknown, context: unknown) => Promise<void> }
		>
		const fading = actions['volume'].callback({ options: { device: 'A', volume: 0, fade: 20 } }, {})
		await vi.advanceTimersByTimeAsync(1000)
		expect(device.SetVolume.mock.calls.length).toBeGreaterThan(0)
		return { device, module, fading }
	}

	it('stops when the module is destroyed, instead of carrying on talking to the speaker', async () => {
		const { device, module, fading } = await startFade()

		await module.instance.destroy()
		const sent = device.SetVolume.mock.calls.length
		await vi.advanceTimersByTimeAsync(30_000)
		await fading

		expect(device.SetVolume.mock.calls.length).toBe(sent)
	})

	it('stops when the settings change and the module connects again', async () => {
		const { device, module, fading } = await startFade()

		await module.instance.configUpdated(config({ host: '10.0.0.6' }))
		const sent = device.SetVolume.mock.calls.length
		await vi.advanceTimersByTimeAsync(30_000)
		await fading

		expect(device.SetVolume.mock.calls.length).toBe(sent)
	})
})

describe('network interface for speaker updates', () => {
	it('uses the address which was detected automatically by default', async () => {
		await start([sonosDevice('A', 'Kitchen')])
		expect(sonos.listener.UpdateSettings).toHaveBeenCalledWith({ host: '192.168.1.10' })
	})

	it('falls back to automatic, and says so, when the chosen address no longer exists', async () => {
		const module = await start([sonosDevice('A', 'Kitchen')], { listenerHost: '203.0.113.99' })

		expect(module.log).toHaveBeenCalledWith('warn', expect.stringContaining('no longer exists'))
		expect(sonos.listener.UpdateSettings).toHaveBeenCalledWith({ host: '192.168.1.10' })
	})
})

const GROUP_CHANGE_FEEDBACKS = [
	'grouped',
	'coordinator',
	'playing',
	'paused',
	'stopped',
	'repeat',
	'shuffle',
	'album_art',
	'track_info',
]

describe('speaker updates', () => {
	it.each([
		[SonosEvents.Volume, ['volume']],
		[SonosEvents.Mute, ['mute']],
		// The art is dimmed while paused or stopped, and the progress only moves while playing
		[SonosEvents.CurrentTransportState, ['playing', 'paused', 'stopped', 'album_art', 'track_progress']],
		// Joining or leaving a group changes which speaker the track, play state and play mode are read from
		[SonosEvents.Coordinator, GROUP_CHANGE_FEEDBACKS],
		[SonosEvents.GroupName, GROUP_CHANGE_FEEDBACKS],
	])('redraws the matching feedbacks on a %s event', async (event, feedbacks) => {
		const device = sonosDevice('A', 'Kitchen')
		const module = await start([device])
		module.call('checkFeedbacks').mockClear()

		device.Events.emit(event)
		expect(module.call('checkFeedbacks')).toHaveBeenCalledWith(feedbacks)
	})

	it('tells the fader about a volume which a speaker reports, so a fade can give way to a manual change', async () => {
		const noteVolume = vi.spyOn(VolumeFader.prototype, 'noteVolume')
		const device = sonosDevice('A', 'Kitchen')
		await start([device])

		device.Events.emit(SonosEvents.Volume, 33)
		expect(noteVolume).toHaveBeenCalledWith(device, 33)
	})

	it('updates the variables when a speaker reports a new volume', async () => {
		const device = sonosDevice('A', 'Kitchen')
		const module = await start([device])
		module.call('setVariableValues').mockClear()

		device.Events.emit(SonosEvents.Volume)
		expect(module.call('setVariableValues')).toHaveBeenCalled()
	})

	it('redraws the album art and track information when the track changes', async () => {
		const device = sonosDevice('A', 'Kitchen')
		const module = await start([device])
		module.call('checkFeedbacks').mockClear()

		device.Events.emit(SonosEvents.CurrentTrackMetadata, { Title: 'New song', AlbumArtUri: 'http://speaker/art' })
		expect(module.call('checkFeedbacks')).toHaveBeenCalledWith(['album_art', 'track_info'])
	})

	it('uses the track a speaker reports', async () => {
		const device = sonosDevice('A', 'Kitchen')
		const module = await start([device])

		device.Events.emit(SonosEvents.CurrentTrackMetadata, { Title: 'New song', Artist: 'Band' })
		const values = lastArg(module.call('setVariableValues')) as Record<string, unknown>
		expect(values['device.A.track_title']).toBe('New song')
		expect(values['device.A.track_artist']).toBe('Band')
	})

	it('explains a failed subscription once, however often it repeats', async () => {
		const device = sonosDevice('A', 'Kitchen')
		const module = await start([device])

		device.Events.emit(SonosEvents.SubscriptionError, new Error('blocked by firewall'))
		device.Events.emit(SonosEvents.SubscriptionError, new Error('blocked by firewall'))
		device.Events.emit(SonosEvents.SubscriptionError, new Error('something else'))

		const warnings = module.log.mock.calls.filter(
			([level, message]) => level === 'warn' && String(message).includes('are not reaching'),
		)
		expect(warnings).toHaveLength(2)
	})
})

describe('polling', () => {
	it('reads the speakers again at the chosen interval and updates what changed', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
		const device = sonosDevice('A', 'Kitchen', 40)
		const module = await start([device], { pollInterval: 5 })

		device.RenderingControlService.GetVolume.mockResolvedValue({ CurrentVolume: 33 })
		module.call('checkAllFeedbacks').mockClear()
		await vi.advanceTimersByTimeAsync(5000)

		const values = lastArg(module.call('setVariableValues')) as Record<string, unknown>
		expect(values['device.A.volume']).toBe(33)
		expect(module.call('checkAllFeedbacks')).toHaveBeenCalled()
	})

	it('leaves the variables alone when nothing changed', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
		const module = await start([sonosDevice('A', 'Kitchen')], { pollInterval: 5 })
		module.call('setVariableValues').mockClear()

		await vi.advanceTimersByTimeAsync(10_000)
		expect(module.call('setVariableValues')).not.toHaveBeenCalled()
	})

	it('does not poll when the interval is 0', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
		const device = sonosDevice('A', 'Kitchen')
		await start([device], { pollInterval: 0 })
		device.RenderingControlService.GetVolume.mockClear()

		await vi.advanceTimersByTimeAsync(60_000)
		expect(device.RenderingControlService.GetVolume).not.toHaveBeenCalled()
	})

	it('does not start a new poll while the last one is still running', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
		const device = sonosDevice('A', 'Kitchen')
		await start([device], { pollInterval: 1 })

		device.RenderingControlService.GetVolume.mockClear()
		device.RenderingControlService.GetVolume.mockReturnValue(new Promise(() => {}))
		await vi.advanceTimersByTimeAsync(5000)

		expect(device.RenderingControlService.GetVolume).toHaveBeenCalledTimes(1)
	})
})

describe('track progress', () => {
	it('redraws the gauges when what they show is changed with the button', async () => {
		const device = sonosDevice('A', 'Kitchen')
		const module = await start([device])
		module.call('checkFeedbacks').mockClear()

		const actions = lastArg(module.call('setActionDefinitions')) as Record<
			string,
			{ callback: (event: unknown, context: unknown) => Promise<void> }
		>
		await actions['progress_view'].callback({ options: { device: 'A', mode: 'cycle' } }, {})

		expect(module.call('checkFeedbacks')).toHaveBeenCalledWith(['track_progress'])
	})

	/** A speaker which is in a track a minute in, of four minutes */
	function inATrack(transport = 'PLAYING') {
		const device = sonosDevice('A', 'Kitchen')
		device.AVTransportService.GetPositionInfo.mockResolvedValue({
			TrackURI: 'x-file:song',
			TrackMetaData: { Title: 'Song' },
			RelTime: '0:01:00',
			TrackDuration: '0:04:00',
		})
		device.AVTransportService.GetTransportInfo.mockResolvedValue({ CurrentTransportState: transport })
		return device
	}

	describe('the timer', () => {
		it('updates the progress every second while a track is playing', async () => {
			vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
			const module = await start([inATrack()])
			module.call('setVariableValues').mockClear()
			module.call('checkFeedbacks').mockClear()

			await vi.advanceTimersByTimeAsync(1000)

			const values = lastArg(module.call('setVariableValues')) as Record<string, unknown>
			expect(values['device.A.position']).toBe('1:00')
			expect(values['device.A.remaining']).toBe('-3:00')
			expect(values['device.A.progress']).toBe(25)
			expect(module.call('checkFeedbacks')).toHaveBeenCalledWith(['track_progress'])
		})

		it('only updates the progress variables, as nothing else changes by the second', async () => {
			vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
			const module = await start([inATrack()])
			module.call('setVariableValues').mockClear()

			await vi.advanceTimersByTimeAsync(1000)
			const names = Object.keys(lastArg(module.call('setVariableValues')) as object).map((id) =>
				id.split('.').slice(2).join('.'),
			)
			expect(names.sort()).toEqual(['duration', 'position', 'progress', 'remaining'])
		})

		it('only moves on the speakers which are playing', async () => {
			vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
			const playing = inATrack()
			const paused = inATrack('PAUSED_PLAYBACK')
			Object.assign(paused, { Uuid: 'B', Name: 'Office' })
			const module = await start([playing, paused])
			module.call('setVariableValues').mockClear()

			await vi.advanceTimersByTimeAsync(1000)
			const values = lastArg(module.call('setVariableValues')) as Record<string, unknown>
			expect(Object.keys(values).every((id) => id.startsWith('device.A.'))).toBe(true)
		})

		it('leaves everything alone while nothing is playing', async () => {
			vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
			const module = await start([inATrack('PAUSED_PLAYBACK')])
			module.call('setVariableValues').mockClear()
			module.call('checkFeedbacks').mockClear()

			await vi.advanceTimersByTimeAsync(5000)
			expect(module.call('setVariableValues')).not.toHaveBeenCalled()
			expect(module.call('checkFeedbacks')).not.toHaveBeenCalled()
		})

		it('leaves everything alone for a track with no length, such as a stream', async () => {
			vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
			const device = inATrack()
			device.AVTransportService.GetPositionInfo.mockResolvedValue({
				TrackURI: 'x-rincon-mp3radio://a',
				RelTime: '0:00:09',
				TrackDuration: '0:00:00',
			})
			const module = await start([device])
			module.call('setVariableValues').mockClear()

			await vi.advanceTimersByTimeAsync(5000)
			expect(module.call('setVariableValues')).not.toHaveBeenCalled()
		})

		it('only updates the chosen speaker when the module is set to one', async () => {
			vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
			const other = inATrack()
			const chosen = inATrack()
			Object.assign(chosen, { Uuid: 'B', Name: 'Office' })
			const module = await start([other, chosen], { controlOnly: 'B' })
			module.call('setVariableValues').mockClear()

			await vi.advanceTimersByTimeAsync(1000)
			const values = lastArg(module.call('setVariableValues')) as Record<string, unknown>
			expect(Object.keys(values).every((id) => id.startsWith('device.B.'))).toBe(true)
		})

		it('stops when the module is destroyed', async () => {
			vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
			const module = await start([inATrack()])
			await module.instance.destroy()
			module.call('setVariableValues').mockClear()

			await vi.advanceTimersByTimeAsync(10_000)
			expect(module.call('setVariableValues')).not.toHaveBeenCalled()
		})
	})

	describe('reading the position again when something changes', () => {
		it.each([
			[SonosEvents.CurrentTrackMetadata, { Title: 'Next song' }],
			[SonosEvents.CurrentTransportState, undefined],
			[SonosEvents.Coordinator, undefined],
		])('does so soon after a %s event, once however many there are', async (event, payload) => {
			const device = inATrack()
			await start([device])
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
			device.AVTransportService.GetPositionInfo.mockClear()

			device.Events.emit(event, payload)
			device.Events.emit(event, payload)
			expect(device.AVTransportService.GetPositionInfo).not.toHaveBeenCalled()

			await vi.advanceTimersByTimeAsync(1000)
			expect(device.AVTransportService.GetPositionInfo).toHaveBeenCalledTimes(1)
		})

		it('does so even when reading the speakers regularly is turned off', async () => {
			const device = inATrack()
			await start([device], { pollInterval: 0 })
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
			device.AVTransportService.GetPositionInfo.mockClear()

			device.Events.emit(SonosEvents.CurrentTransportState)
			await vi.advanceTimersByTimeAsync(1000)
			expect(device.AVTransportService.GetPositionInfo).toHaveBeenCalledTimes(1)
		})

		it('updates the progress with what it reads', async () => {
			const device = inATrack('PAUSED_PLAYBACK')
			const module = await start([device])
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
			device.AVTransportService.GetPositionInfo.mockResolvedValue({
				TrackURI: 'x-file:other',
				TrackMetaData: { Title: 'Other' },
				RelTime: '0:02:00',
				TrackDuration: '0:03:00',
			})
			module.call('setVariableValues').mockClear()

			device.Events.emit(SonosEvents.CurrentTrackMetadata, { Title: 'Other' })
			await vi.advanceTimersByTimeAsync(1000)

			const values = lastArg(module.call('setVariableValues')) as Record<string, unknown>
			expect(values['device.A.position']).toBe('2:00')
			expect(values['device.A.remaining']).toBe('-1:00')
		})

		it('reads again once the reading under way is done, if a change came in while it was going on', async () => {
			vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
			const device = inATrack()
			await start([device], { pollInterval: 5 })
			device.AVTransportService.GetPositionInfo.mockClear()
			let finishOld: (reading: unknown) => void = () => {}
			device.AVTransportService.GetPositionInfo.mockReturnValueOnce(new Promise((resolve) => (finishOld = resolve)))

			// The regular reading starts, and waits for the speaker
			await vi.advanceTimersByTimeAsync(5000)
			expect(device.AVTransportService.GetPositionInfo).toHaveBeenCalledTimes(1)

			// The track changes meanwhile, which that reading may not have seen
			device.Events.emit(SonosEvents.CurrentTrackMetadata, { Title: 'Next song' })
			await vi.advanceTimersByTimeAsync(1000)
			expect(device.AVTransportService.GetPositionInfo).toHaveBeenCalledTimes(1)

			finishOld({
				TrackURI: 'x-file:old',
				TrackMetaData: { Title: 'Old' },
				RelTime: '0:03:00',
				TrackDuration: '0:04:00',
			})
			await vi.advanceTimersByTimeAsync(0)
			expect(device.AVTransportService.GetPositionInfo).toHaveBeenCalledTimes(2)
		})

		it('does not keep reading again when nothing new has come in', async () => {
			vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
			const device = inATrack()
			await start([device], { pollInterval: 5 })
			device.AVTransportService.GetPositionInfo.mockClear()

			await vi.advanceTimersByTimeAsync(5000)
			await vi.advanceTimersByTimeAsync(0)
			expect(device.AVTransportService.GetPositionInfo).toHaveBeenCalledTimes(1)
		})

		it('only reads the position, not everything, when reading the speakers regularly is turned off', async () => {
			const device = inATrack()
			await start([device], { pollInterval: 0 })
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
			for (const mock of [
				device.AVTransportService.GetPositionInfo,
				device.AVTransportService.GetTransportInfo,
				device.RenderingControlService.GetVolume,
				device.RenderingControlService.GetMute,
			]) {
				mock.mockClear()
			}

			device.Events.emit(SonosEvents.CurrentTransportState)
			await vi.advanceTimersByTimeAsync(1000)

			expect(device.AVTransportService.GetPositionInfo).toHaveBeenCalledTimes(1)
			expect(device.AVTransportService.GetTransportInfo).not.toHaveBeenCalled()
			expect(device.RenderingControlService.GetVolume).not.toHaveBeenCalled()
			expect(device.RenderingControlService.GetMute).not.toHaveBeenCalled()
		})

		it('only reads the position, as the speakers say everything else themselves, when they are also read regularly', async () => {
			const device = inATrack()
			await start([device], { pollInterval: 5 })
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
			device.AVTransportService.GetPositionInfo.mockClear()
			device.AVTransportService.GetTransportInfo.mockClear()
			device.RenderingControlService.GetVolume.mockClear()

			device.Events.emit(SonosEvents.CurrentTransportState)
			await vi.advanceTimersByTimeAsync(1000)

			expect(device.AVTransportService.GetPositionInfo).toHaveBeenCalledTimes(1)
			expect(device.AVTransportService.GetTransportInfo).not.toHaveBeenCalled()
			expect(device.RenderingControlService.GetVolume).not.toHaveBeenCalled()
		})

		it('ignores a reading which finishes after the module has connected again', async () => {
			const device = inATrack()
			const module = await start([device])
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

			// A reading of the position is under way, and waits for the speaker
			let finishOld: (reading: unknown) => void = () => {}
			device.AVTransportService.GetPositionInfo.mockReturnValueOnce(new Promise((resolve) => (finishOld = resolve)))
			device.Events.emit(SonosEvents.CurrentTransportState)
			await vi.advanceTimersByTimeAsync(1000)

			// The settings change, and the module connects again, reading the speaker for itself
			await module.instance.configUpdated(config({ host: '10.0.0.6' }))
			vi.useRealTimers()
			await vi.waitFor(() => expect(module.call('checkAllFeedbacks').mock.calls.length).toBeGreaterThan(1))

			// Then the old reading finishes, with a position from before
			finishOld({
				TrackURI: 'x-file:old',
				TrackMetaData: { Title: 'Old' },
				RelTime: '0:03:00',
				TrackDuration: '0:04:00',
			})
			await new Promise((resolve) => setTimeout(resolve, 20))

			const feedbacks = lastArg(module.call('setFeedbackDefinitions')) as Record<
				string,
				{ callback: (event: unknown, context: unknown) => Promise<{ text?: string }> }
			>
			const shown = await feedbacks['track_progress'].callback({ options: { device: 'A', view: 'elapsed' } }, {})
			expect(shown.text).toBe('1:00')
		})

		it('shows that the progress is gone when a reading finds none and nothing else changed', async () => {
			vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
			const device = inATrack()
			const module = await start([device], { pollInterval: 5 })
			expect((lastArg(module.call('setVariableValues')) as Record<string, unknown>)['device.A.position']).toBe('1:00')

			// A stream starts: the track and everything else look just the same to the module, but it has no length
			device.AVTransportService.GetPositionInfo.mockResolvedValue({
				TrackURI: 'x-file:song',
				TrackMetaData: { Title: 'Song' },
				RelTime: '0:00:09',
				TrackDuration: '0:00:00',
			})
			module.call('setVariableValues').mockClear()
			module.call('checkFeedbacks').mockClear()
			await vi.advanceTimersByTimeAsync(5000)

			const values = lastArg(module.call('setVariableValues')) as Record<string, unknown>
			expect(values['device.A.position']).toBe('')
			expect(values['device.A.progress']).toBeUndefined()
			expect(module.call('checkFeedbacks')).toHaveBeenCalledWith(['track_progress'])
		})

		it('does not start another read while the last one has not finished', async () => {
			const device = inATrack()
			await start([device])
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
			device.AVTransportService.GetPositionInfo.mockClear()
			device.AVTransportService.GetPositionInfo.mockReturnValue(new Promise(() => {}))

			device.Events.emit(SonosEvents.CurrentTransportState)
			await vi.advanceTimersByTimeAsync(1000)
			device.Events.emit(SonosEvents.CurrentTransportState)
			await vi.advanceTimersByTimeAsync(1000)

			expect(device.AVTransportService.GetPositionInfo).toHaveBeenCalledTimes(1)
		})

		it('is not done after the module has been destroyed', async () => {
			const device = inATrack()
			const module = await start([device])
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
			device.AVTransportService.GetPositionInfo.mockClear()

			device.Events.emit(SonosEvents.CurrentTransportState)
			await module.instance.destroy()
			await vi.advanceTimersByTimeAsync(5000)

			expect(device.AVTransportService.GetPositionInfo).not.toHaveBeenCalled()
		})
	})
})

describe('shutting down', () => {
	it('stops polling and listening to the speakers', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
		const device = sonosDevice('A', 'Kitchen')
		const module = await start([device], { pollInterval: 1 })

		await module.instance.destroy()
		device.RenderingControlService.GetVolume.mockClear()
		await vi.advanceTimersByTimeAsync(10_000)

		expect(device.RenderingControlService.GetVolume).not.toHaveBeenCalled()
		expect(device.CancelEvents).toHaveBeenCalled()
		expect(connectedManager().CancelSubscription).toHaveBeenCalled()
	})

	it('ignores a connection which finishes after the module was destroyed', async () => {
		let finish: (ok: boolean) => void = () => {}
		sonos.initResults.push(new Promise<boolean>((resolve) => (finish = resolve)))
		sonos.devices.push(sonosDevice('A', 'Kitchen'))
		const module = createModule()
		await module.instance.init(config())

		await module.instance.destroy()
		finish(true)
		await new Promise((resolve) => setTimeout(resolve, 20))

		expect(module.call('setActionDefinitions')).not.toHaveBeenCalled()
	})
})

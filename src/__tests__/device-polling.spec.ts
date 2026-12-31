import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DeviceStateStore, pollDevices, pollPositions } from '../device-state.js'
import { asDevice, fakeDevice, fakeManager, withMocks } from './helpers.js'

const resolved = (value: unknown): ReturnType<typeof vi.fn> => vi.fn().mockResolvedValue(value)

/** A speaker which answers the status calls used for polling */
function pollableDevice(uuid: string) {
	const device = withMocks(fakeDevice(uuid, uuid), {
		AVTransportService: {
			GetTransportInfo: resolved({ CurrentTransportState: 'PLAYING' }),
			GetTransportSettings: resolved({ PlayMode: 'SHUFFLE' }),
			GetPositionInfo: resolved({ TrackURI: 'x-file:song', TrackMetaData: { Title: 'Song', Artist: 'Band' } }),
		},
		RenderingControlService: {
			GetVolume: resolved({ CurrentVolume: 35 }),
			GetMute: resolved({ CurrentMute: true }),
			GetOutputFixed: resolved({ CurrentFixed: false }),
		},
	})
	// Nothing has been pushed by events, so the polled values are used
	device.Volume = undefined
	device.Muted = undefined
	return device
}

describe('pollDevices', () => {
	it('reads the status of a speaker into the store', async () => {
		const device = pollableDevice('A')
		const state = new DeviceStateStore()
		const { changed } = await pollDevices(fakeManager([device]), state)

		expect(changed).toBe(true)
		expect(state.volume(asDevice(device))).toBe(35)
		expect(state.muted(asDevice(device))).toBe(true)
		expect(state.transportState(asDevice(device))).toBe('PLAYING')
		expect(state.trackUri(asDevice(device))).toBe('x-file:song')
		expect(state.playMode(asDevice(device))).toEqual({ shuffle: true, repeat: 'all' })
		expect(state.track(asDevice(device))).toEqual({ Title: 'Song', Artist: 'Band' })
	})

	it('reports a change only when something is different from the last poll', async () => {
		const device = pollableDevice('A')
		const manager = fakeManager([device])
		const state = new DeviceStateStore()

		expect((await pollDevices(manager, state)).changed).toBe(true)
		expect((await pollDevices(manager, state)).changed).toBe(false)

		device.RenderingControlService.GetVolume.mockResolvedValue({ CurrentVolume: 36 })
		expect((await pollDevices(manager, state)).changed).toBe(true)
	})

	it('reports a changed track', async () => {
		const device = pollableDevice('A')
		const manager = fakeManager([device])
		const state = new DeviceStateStore()
		await pollDevices(manager, state)

		device.AVTransportService.GetPositionInfo.mockResolvedValue({
			TrackURI: 'x-file:song',
			TrackMetaData: { Title: 'Another song' },
		})
		expect((await pollDevices(manager, state)).changed).toBe(true)
		expect(state.track(asDevice(device))).toEqual({ Title: 'Another song' })
	})

	it('keeps going when a speaker fails to answer part of the status', async () => {
		const device = pollableDevice('A')
		device.RenderingControlService.GetVolume.mockRejectedValue(new Error('timeout'))
		const state = new DeviceStateStore()

		await expect(pollDevices(fakeManager([device]), state)).resolves.toMatchObject({ changed: true })
		expect(state.volume(asDevice(device))).toBeUndefined()
		expect(state.muted(asDevice(device))).toBe(true)
	})

	it('does not read the playback status of a speaker which is not its group coordinator', async () => {
		const coordinator = pollableDevice('A')
		const member = pollableDevice('B')
		member.Coordinator = coordinator
		member.IsCoordinator = false
		const state = new DeviceStateStore()
		await pollDevices(fakeManager([coordinator, member]), state)

		// The member shares what its coordinator plays, but has its own volume
		expect(coordinator.AVTransportService.GetTransportInfo).toHaveBeenCalledOnce()
		expect(member.AVTransportService.GetTransportInfo).not.toHaveBeenCalled()
		expect(state.transportState(asDevice(member))).toBe('PLAYING')
		expect(member.RenderingControlService.GetVolume).toHaveBeenCalledOnce()
	})

	it('ignores track details which are not an object', async () => {
		const device = pollableDevice('A')
		device.AVTransportService.GetPositionInfo.mockResolvedValue({ TrackURI: 'x', TrackMetaData: 'NOT_IMPLEMENTED' })
		const state = new DeviceStateStore()
		await pollDevices(fakeManager([device]), state)
		expect(state.track(asDevice(device))).toBeUndefined()
	})

	it('has nothing to do without speakers', async () => {
		expect(await pollDevices(fakeManager([]), new DeviceStateStore())).toEqual({ changed: false, answered: false })
	})

	it('says a speaker answered when any part of its own status could be read', async () => {
		const device = pollableDevice('A')
		device.RenderingControlService.GetVolume.mockRejectedValue(new Error('timeout'))
		expect((await pollDevices(fakeManager([device]), new DeviceStateStore())).answered).toBe(true)
	})

	it('says a coordinator answered when only its playback status could be read', async () => {
		const device = pollableDevice('A')
		for (const request of Object.values(device.RenderingControlService)) {
			request.mockRejectedValue(new Error('fault'))
		}
		expect((await pollDevices(fakeManager([device]), new DeviceStateStore())).answered).toBe(true)
	})

	it('says no speaker answered when none of the requests to the speakers themselves worked', async () => {
		const coordinator = pollableDevice('A')
		const member = pollableDevice('B')
		member.Coordinator = coordinator
		member.IsCoordinator = false
		for (const device of [coordinator, member]) {
			device.RenderingControlService.GetVolume.mockRejectedValue(new Error('unreachable'))
			device.RenderingControlService.GetMute.mockRejectedValue(new Error('unreachable'))
			device.RenderingControlService.GetOutputFixed.mockRejectedValue(new Error('unreachable'))
		}
		for (const request of Object.values(coordinator.AVTransportService)) {
			request.mockRejectedValue(new Error('unreachable'))
		}
		const { answered } = await pollDevices(fakeManager([coordinator, member]), new DeviceStateStore())
		expect(answered).toBe(false)
	})
})

describe('pollDevices and the position in the track', () => {
	beforeEach(() => {
		vi.useFakeTimers()
		vi.setSystemTime(1_000_000)
	})
	afterEach(() => {
		vi.useRealTimers()
	})

	const reading = (position: string, duration: string) => ({
		TrackURI: 'x-file:song',
		TrackMetaData: { Title: 'Song' },
		RelTime: position,
		TrackDuration: duration,
	})

	it('reads how far into the track a speaker is, and how long the track is', async () => {
		const device = pollableDevice('A')
		device.AVTransportService.GetPositionInfo.mockResolvedValue(reading('0:01:05', '0:04:00'))
		const state = new DeviceStateStore()
		await pollDevices(fakeManager([device]), state)

		expect(state.progress(asDevice(device))).toMatchObject({ position: 65, duration: 240 })
	})

	it.each([
		['NOT_IMPLEMENTED', 'NOT_IMPLEMENTED'],
		['0:00:12', '0:00:00'],
		['0:00:12', ''],
	])('has no progress for a track which has no length (%s of %s), such as a stream', async (position, duration) => {
		const device = pollableDevice('A')
		device.AVTransportService.GetPositionInfo.mockResolvedValue(reading(position, duration))
		const state = new DeviceStateStore()
		await pollDevices(fakeManager([device]), state)

		expect(state.progress(asDevice(device))).toBeUndefined()
	})

	it('copes with a speaker which does not report a position', async () => {
		const device = pollableDevice('A')
		const state = new DeviceStateStore()
		await expect(pollDevices(fakeManager([device]), state)).resolves.toMatchObject({ changed: true })
		expect(state.progress(asDevice(device))).toBeUndefined()
	})

	it('does not count the position moving on as a change, as that happens all the time', async () => {
		const device = pollableDevice('A')
		const manager = fakeManager([device])
		const state = new DeviceStateStore()
		device.AVTransportService.GetPositionInfo.mockResolvedValue(reading('0:01:05', '0:04:00'))
		await pollDevices(manager, state)

		device.AVTransportService.GetPositionInfo.mockResolvedValue(reading('0:01:10', '0:04:00'))
		expect((await pollDevices(manager, state)).changed).toBe(false)
		expect(state.progress(asDevice(device))?.position).toBe(70)
	})

	it('keeps the position through one failed reading, and forgets it after two in a row', async () => {
		const device = pollableDevice('A')
		const manager = fakeManager([device])
		const state = new DeviceStateStore()
		device.AVTransportService.GetPositionInfo.mockResolvedValue(reading('0:01:05', '0:04:00'))
		await pollDevices(manager, state)
		expect(state.progress(asDevice(device))).toBeDefined()

		device.AVTransportService.GetPositionInfo.mockRejectedValue(new Error('timeout'))
		await pollDevices(manager, state)
		expect(state.progress(asDevice(device))).toBeDefined()

		await pollDevices(manager, state)
		expect(state.progress(asDevice(device))).toBeUndefined()
	})

	it('starts counting failed readings again after one which worked', async () => {
		const device = pollableDevice('A')
		const manager = fakeManager([device])
		const state = new DeviceStateStore()
		const good = reading('0:01:05', '0:04:00')

		device.AVTransportService.GetPositionInfo.mockResolvedValue(good)
		await pollDevices(manager, state)
		device.AVTransportService.GetPositionInfo.mockRejectedValue(new Error('timeout'))
		await pollDevices(manager, state)
		device.AVTransportService.GetPositionInfo.mockResolvedValue(good)
		await pollDevices(manager, state)
		device.AVTransportService.GetPositionInfo.mockRejectedValue(new Error('timeout'))
		await pollDevices(manager, state)

		expect(state.progress(asDevice(device))).toBeDefined()
	})

	it('does not count the time as played from a reading which was taken while paused', async () => {
		const device = pollableDevice('A')
		device.AVTransportService.GetTransportInfo.mockResolvedValue({ CurrentTransportState: 'PAUSED_PLAYBACK' })
		device.AVTransportService.GetPositionInfo.mockResolvedValue(reading('0:01:05', '0:04:00'))
		const state = new DeviceStateStore()
		await pollDevices(fakeManager([device]), state)

		vi.setSystemTime(1_000_000 + 30_000)
		expect(state.progress(asDevice(device))?.position).toBe(65)
	})

	it('counts the time as played from a reading which was taken while playing', async () => {
		const device = pollableDevice('A')
		device.AVTransportService.GetPositionInfo.mockResolvedValue(reading('0:01:05', '0:04:00'))
		const state = new DeviceStateStore()
		await pollDevices(fakeManager([device]), state)

		vi.setSystemTime(1_000_000 + 30_000)
		expect(state.progress(asDevice(device))?.position).toBe(95)
	})

	it('forgets the position of a speaker which is no longer the coordinator of its group', async () => {
		const device = pollableDevice('A')
		const state = new DeviceStateStore()
		state.setPosition('A', 65, 240)
		device.IsCoordinator = false

		await pollDevices(fakeManager([device]), state)
		expect(state.progress(asDevice(device))).toBeUndefined()
	})

	it('forgets the position when the speaker stops reporting one, such as when a stream starts', async () => {
		const device = pollableDevice('A')
		const manager = fakeManager([device])
		const state = new DeviceStateStore()
		device.AVTransportService.GetPositionInfo.mockResolvedValue(reading('0:01:05', '0:04:00'))
		await pollDevices(manager, state)

		device.AVTransportService.GetPositionInfo.mockResolvedValue(reading('0:00:30', '0:00:00'))
		await pollDevices(manager, state)
		expect(state.progress(asDevice(device))).toBeUndefined()
	})
})

describe('pollPositions', () => {
	beforeEach(() => {
		vi.useFakeTimers()
		vi.setSystemTime(1_000_000)
	})
	afterEach(() => {
		vi.useRealTimers()
	})

	const reading = (position: string, duration: string) => ({ RelTime: position, TrackDuration: duration })

	it('reads where the track is, and nothing else about the speaker', async () => {
		const device = pollableDevice('A')
		device.AVTransportService.GetPositionInfo.mockResolvedValue(reading('0:01:05', '0:04:00'))
		const state = new DeviceStateStore()
		await pollPositions(fakeManager([device]), state)

		expect(state.progress(asDevice(device))).toMatchObject({ position: 65, duration: 240 })
		expect(device.AVTransportService.GetTransportInfo).not.toHaveBeenCalled()
		expect(device.RenderingControlService.GetVolume).not.toHaveBeenCalled()
		expect(device.RenderingControlService.GetMute).not.toHaveBeenCalled()
	})

	it('only asks the speakers which are the coordinator of a group', async () => {
		const coordinator = pollableDevice('A')
		const member = pollableDevice('B')
		member.Coordinator = coordinator
		member.IsCoordinator = false
		await pollPositions(fakeManager([coordinator, member]), new DeviceStateStore())

		expect(coordinator.AVTransportService.GetPositionInfo).toHaveBeenCalledOnce()
		expect(member.AVTransportService.GetPositionInfo).not.toHaveBeenCalled()
	})

	it('forgets the position of a track with no length at once', async () => {
		const device = pollableDevice('A')
		const state = new DeviceStateStore()
		state.setPosition('A', 65, 240)

		device.AVTransportService.GetPositionInfo.mockResolvedValue(reading('0:00:12', '0:00:00'))
		await pollPositions(fakeManager([device]), state)
		expect(state.progress(asDevice(device))).toBeUndefined()
	})

	it('keeps the position through one failed reading, and forgets it after two in a row', async () => {
		const device = pollableDevice('A')
		const manager = fakeManager([device])
		const state = new DeviceStateStore()
		state.setPosition('A', 65, 240)
		device.AVTransportService.GetPositionInfo.mockRejectedValue(new Error('timeout'))

		await pollPositions(manager, state)
		expect(state.progress(asDevice(device))).toBeDefined()
		await pollPositions(manager, state)
		expect(state.progress(asDevice(device))).toBeUndefined()
	})

	it('forgets the position of a speaker which is not a coordinator', async () => {
		const device = pollableDevice('A')
		device.IsCoordinator = false
		const state = new DeviceStateStore()
		state.setPosition('A', 65, 240)

		await pollPositions(fakeManager([device]), state)
		expect(state.progress(asDevice(device))).toBeUndefined()
	})

	it('has nothing to do without speakers', async () => {
		await expect(pollPositions(fakeManager([]), new DeviceStateStore())).resolves.toBeUndefined()
	})
})

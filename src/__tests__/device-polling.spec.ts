import { describe, expect, it, vi } from 'vitest'
import { DeviceStateStore, pollDevices } from '../device-state.js'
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
		const changed = await pollDevices(fakeManager([device]), state)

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

		expect(await pollDevices(manager, state)).toBe(true)
		expect(await pollDevices(manager, state)).toBe(false)

		device.RenderingControlService.GetVolume.mockResolvedValue({ CurrentVolume: 36 })
		expect(await pollDevices(manager, state)).toBe(true)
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
		expect(await pollDevices(manager, state)).toBe(true)
		expect(state.track(asDevice(device))).toEqual({ Title: 'Another song' })
	})

	it('keeps going when a speaker fails to answer part of the status', async () => {
		const device = pollableDevice('A')
		device.RenderingControlService.GetVolume.mockRejectedValue(new Error('timeout'))
		const state = new DeviceStateStore()

		await expect(pollDevices(fakeManager([device]), state)).resolves.toBe(true)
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
		expect(await pollDevices(fakeManager([]), new DeviceStateStore())).toBe(false)
	})
})

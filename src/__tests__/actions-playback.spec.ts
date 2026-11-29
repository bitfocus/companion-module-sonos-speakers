import { describe, expect, it, vi } from 'vitest'
import { ActionId } from '../action-ids.js'
import { fakeContext, fakeDevice, runAction, withMocks } from './helpers.js'

const resolved = (value?: unknown): ReturnType<typeof vi.fn> => vi.fn().mockResolvedValue(value)

/** A speaker with the playback calls the actions use */
function playbackDevice(uuid = 'A') {
	return withMocks(fakeDevice(uuid, 'Kitchen'), {
		AVTransportService: {
			GetPositionInfo: resolved({ RelTime: '0:01:00', TrackDuration: '0:03:00', Track: 2 }),
			GetCrossfadeMode: resolved({ CrossfadeMode: false }),
			SetCrossfadeMode: resolved(),
			RemoveTrackFromQueue: resolved(),
			RemoveAllTracksFromQueue: resolved(),
			SetAVTransportURI: resolved(),
		},
		Stop: resolved(),
		SeekPosition: resolved(),
		SeekTrack: resolved(),
		SwitchToQueue: resolved(),
		SwitchToLineIn: resolved(),
		SwitchToTV: resolved(),
		GetQueue: resolved({ TotalMatches: 3 }),
		GetRepeat: resolved('Off'),
		SetRepeat: resolved(),
		GetShuffle: resolved(false),
		SetShuffle: resolved(),
	})
}

/** Whether the mocks were each called once, in the order given */
const callOrder = (...mocks: ReturnType<typeof vi.fn>[]): boolean => {
	const order = mocks.map((mock) => mock.mock.invocationCallOrder[0])
	return order.every((n, i) => n !== undefined && (i === 0 || n > order[i - 1]))
}

const run = async (
	device: ReturnType<typeof playbackDevice>,
	id: ActionId,
	options: Record<string, unknown> = {},
): Promise<void> => runAction(fakeContext([device]), id, { device: device.Uuid, ...options })

describe('playback actions', () => {
	it('stops playback', async () => {
		const device = playbackDevice()
		await run(device, ActionId.Stop)
		expect(device.Stop).toHaveBeenCalledOnce()
	})

	it('reports a failed stop with a readable message', async () => {
		const device = playbackDevice()
		device.Stop.mockRejectedValue(new Error('boom'))
		await expect(run(device, ActionId.Stop)).rejects.toThrow('Sonos: Stop failed: boom')
	})

	it('ignores a speaker which no longer exists', async () => {
		const device = playbackDevice()
		await runAction(fakeContext([device]), ActionId.Stop, { device: 'gone' })
		expect(device.Stop).not.toHaveBeenCalled()
	})

	describe('seek', () => {
		it('jumps to the time given', async () => {
			const device = playbackDevice()
			await run(device, ActionId.Seek, { time: '0:01:30' })
			expect(device.SeekPosition).toHaveBeenCalledWith('0:01:30')
		})

		it.each(['abc', '1:90:00', '90', ''])('rejects the invalid time %j', async (time) => {
			const device = playbackDevice()
			await expect(run(device, ActionId.Seek, { time })).rejects.toThrow('invalid time')
			expect(device.SeekPosition).not.toHaveBeenCalled()
		})
	})

	describe('seek forward/back', () => {
		it('moves from the current position', async () => {
			const device = playbackDevice()
			await run(device, ActionId.SeekRelative, { seconds: 10 })
			expect(device.SeekPosition).toHaveBeenCalledWith('0:01:10')
		})

		it('does not go before the start of the track', async () => {
			const device = playbackDevice()
			await run(device, ActionId.SeekRelative, { seconds: -100 })
			expect(device.SeekPosition).toHaveBeenCalledWith('0:00:00')
		})

		it('stops one second before the end of the track', async () => {
			const device = playbackDevice()
			device.AVTransportService.GetPositionInfo.mockResolvedValue({ RelTime: '0:02:50', TrackDuration: '0:03:00' })
			await run(device, ActionId.SeekRelative, { seconds: 60 })
			expect(device.SeekPosition).toHaveBeenCalledWith('0:02:59')
		})

		it('does not limit the position of a stream which has no length', async () => {
			const device = playbackDevice()
			device.AVTransportService.GetPositionInfo.mockResolvedValue({ RelTime: '0:10:00', TrackDuration: '0:00:00' })
			await run(device, ActionId.SeekRelative, { seconds: 60 })
			expect(device.SeekPosition).toHaveBeenCalledWith('0:11:00')
		})
	})

	describe('repeat', () => {
		it.each([
			['off', 'Off'],
			['all', 'RepeatAll'],
			['one', 'RepeatOne'],
		])('sets repeat %s', async (mode, expected) => {
			const device = playbackDevice()
			await run(device, ActionId.Repeat, { mode })
			expect(device.SetRepeat).toHaveBeenCalledWith(expected)
		})

		it.each([
			['Off', 'RepeatAll'],
			['RepeatAll', 'RepeatOne'],
			['RepeatOne', 'Off'],
		])('cycles from %s to %s', async (current, next) => {
			const device = playbackDevice()
			device.GetRepeat.mockResolvedValue(current)
			await run(device, ActionId.Repeat, { mode: 'cycle' })
			expect(device.SetRepeat).toHaveBeenCalledWith(next)
		})
	})

	describe('shuffle and crossfade', () => {
		it('turns shuffle on and off without reading it', async () => {
			const device = playbackDevice()
			await run(device, ActionId.Shuffle, { mode: 'on' })
			await run(device, ActionId.Shuffle, { mode: 'off' })
			expect(device.SetShuffle.mock.calls).toEqual([[true], [false]])
			expect(device.GetShuffle).not.toHaveBeenCalled()
		})

		it('toggles shuffle from its current state', async () => {
			const device = playbackDevice()
			device.GetShuffle.mockResolvedValue(true)
			await run(device, ActionId.Shuffle, { mode: 'toggle' })
			expect(device.SetShuffle).toHaveBeenCalledWith(false)
		})

		it('sets crossfade, and toggles it from the current state', async () => {
			const device = playbackDevice()
			await run(device, ActionId.Crossfade, { mode: 'on' })
			expect(device.AVTransportService.SetCrossfadeMode).toHaveBeenLastCalledWith({
				InstanceID: 0,
				CrossfadeMode: true,
			})

			device.AVTransportService.GetCrossfadeMode.mockResolvedValue({ CrossfadeMode: true })
			await run(device, ActionId.Crossfade, { mode: 'toggle' })
			expect(device.AVTransportService.SetCrossfadeMode).toHaveBeenLastCalledWith({
				InstanceID: 0,
				CrossfadeMode: false,
			})
		})
	})

	describe('queue', () => {
		it('switches to the queue', async () => {
			const device = playbackDevice()
			await run(device, ActionId.SwitchToQueue)
			expect(device.SwitchToQueue).toHaveBeenCalledOnce()
		})

		it('plays a queue track by switching to the queue, going to the track, then playing', async () => {
			const device = playbackDevice()
			await run(device, ActionId.PlayQueueTrack, { track: 3 })

			expect(device.SeekTrack).toHaveBeenCalledWith(3)
			expect(callOrder(device.SwitchToQueue, device.SeekTrack, device.Play)).toBe(true)
		})

		it('clears a queue which has tracks', async () => {
			const device = playbackDevice()
			await run(device, ActionId.ClearQueue)
			expect(device.AVTransportService.RemoveAllTracksFromQueue).toHaveBeenCalledOnce()
		})

		it('removes the current track from the queue', async () => {
			const device = playbackDevice()
			await run(device, ActionId.RemoveCurrentFromQueue)
			expect(device.AVTransportService.RemoveTrackFromQueue).toHaveBeenCalledWith({
				InstanceID: 0,
				ObjectID: 'Q:0/2',
				UpdateID: 0,
			})
		})

		it('does not remove anything when nothing from the queue is playing', async () => {
			const device = playbackDevice()
			device.AVTransportService.GetPositionInfo.mockResolvedValue({ Track: 0 })
			await run(device, ActionId.RemoveCurrentFromQueue)
			expect(device.AVTransportService.RemoveTrackFromQueue).not.toHaveBeenCalled()
		})
	})

	describe('inputs', () => {
		it('switches to line-in and to the TV input', async () => {
			const device = playbackDevice()
			await run(device, ActionId.LineIn)
			await run(device, ActionId.SwitchToTv)
			expect(device.SwitchToLineIn).toHaveBeenCalledOnce()
			expect(device.SwitchToTV).toHaveBeenCalledOnce()
		})

		it('reports a failed switch with a readable message', async () => {
			const device = playbackDevice()
			device.SwitchToTV.mockRejectedValue(new Error('no TV'))
			await expect(run(device, ActionId.SwitchToTv)).rejects.toThrow('Sonos: Switch to TV failed: no TV')
		})
	})
})

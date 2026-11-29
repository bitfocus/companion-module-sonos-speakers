import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ActionId, GetActionsList } from '../actions.js'
import { fakeContext, fakeDevice, runAction, withMocks } from './helpers.js'

const run = runAction

describe('volume actions', () => {
	beforeEach(() => {
		vi.useFakeTimers()
	})
	afterEach(() => {
		vi.useRealTimers()
	})

	describe('options', () => {
		it.each([ActionId.Volume, ActionId.VolumeDelta])('%s has a fade time which defaults to instant', (id) => {
			const definition = GetActionsList(fakeContext([fakeDevice('A')]))[id]
			const fade = definition?.options.find((option) => option.id === 'fade')

			expect(fade).toMatchObject({ type: 'number', default: 0, min: 0 })
		})
	})

	describe('Set Volume', () => {
		it('sets the volume straight away without a fade time', async () => {
			const device = fakeDevice('A')
			await run(fakeContext([device]), ActionId.Volume, { device: 'A', volume: 30, fade: 0 })

			expect(device.SetVolume).toHaveBeenCalledExactlyOnceWith(30)
		})

		it('still works for buttons saved before the fade option existed', async () => {
			const device = fakeDevice('A')
			await run(fakeContext([device]), ActionId.Volume, { device: 'A', volume: 30 })

			expect(device.SetVolume).toHaveBeenCalledExactlyOnceWith(30)
		})

		it('fades to the volume over the fade time', async () => {
			const device = fakeDevice('A', 'Kitchen', 50)
			const done = run(fakeContext([device]), ActionId.Volume, { device: 'A', volume: 40, fade: 1 })

			await vi.advanceTimersByTimeAsync(1000)
			await done

			// 10 volume points in 1 second is more than one step per 200ms, so it takes 5 steps
			expect(device.SetVolume).toHaveBeenCalledTimes(5)
			expect(device.SetVolume).toHaveBeenLastCalledWith(40)
		})

		it('only changes the chosen speaker', async () => {
			const kitchen = fakeDevice('A')
			const office = fakeDevice('B')
			await run(fakeContext([kitchen, office]), ActionId.Volume, { device: 'B', volume: 10, fade: 0 })

			expect(office.SetVolume).toHaveBeenCalledWith(10)
			expect(kitchen.SetVolume).not.toHaveBeenCalled()
		})

		it('ignores a speaker which no longer exists', async () => {
			const device = fakeDevice('A')
			await run(fakeContext([device]), ActionId.Volume, { device: 'gone', volume: 10, fade: 0 })
			expect(device.SetVolume).not.toHaveBeenCalled()
		})

		it('reports a failure with a readable message', async () => {
			const device = fakeDevice('A')
			device.SetVolume.mockRejectedValue(new Error('speaker offline'))

			await expect(run(fakeContext([device]), ActionId.Volume, { device: 'A', volume: 10, fade: 0 })).rejects.toThrow(
				'Sonos: Set volume failed: speaker offline',
			)
		})

		it('rejects a negative fade time', async () => {
			const device = fakeDevice('A')
			await expect(run(fakeContext([device]), ActionId.Volume, { device: 'A', volume: 10, fade: -1 })).rejects.toThrow(
				"Invalid option 'fade'",
			)
			expect(device.SetVolume).not.toHaveBeenCalled()
		})
	})

	describe('Adjust Volume', () => {
		it('adjusts straight away without a fade time', async () => {
			const device = fakeDevice('A')
			await run(fakeContext([device]), ActionId.VolumeDelta, { device: 'A', delta: -5, fade: 0 })

			expect(device.SetRelativeVolume).toHaveBeenCalledExactlyOnceWith(-5)
		})

		it('fades by the change over the fade time', async () => {
			const device = fakeDevice('A', 'Kitchen', 50)
			const done = run(fakeContext([device]), ActionId.VolumeDelta, { device: 'A', delta: -20, fade: 2 })

			await vi.advanceTimersByTimeAsync(2000)
			await done

			expect(device.SetVolume).toHaveBeenLastCalledWith(30)
		})

		it('lets a later volume change cancel a fade in progress', async () => {
			const device = fakeDevice('A', 'Kitchen', 50)
			const ctx = fakeContext([device])
			const fading = run(ctx, ActionId.Volume, { device: 'A', volume: 0, fade: 10 })

			await vi.advanceTimersByTimeAsync(400)
			await run(ctx, ActionId.Volume, { device: 'A', volume: 70, fade: 0 })
			await vi.advanceTimersByTimeAsync(10_000)
			await fading

			expect(device.SetVolume).toHaveBeenLastCalledWith(70)
		})
	})
})

describe('Load Stream URI', () => {
	const uri = 'x-rincon-mp3radio://example.com/stream'

	it('loads the stream on the speaker itself when it is on its own', async () => {
		const device = fakeDevice('A')
		await run(fakeContext([device]), ActionId.LoadStreamUri, { device: 'A', streamUri: uri, autoplay: true })

		expect(device.SetAVTransportURI).toHaveBeenCalledWith(uri)
		expect(device.Play).toHaveBeenCalledOnce()
	})

	it('loads the stream on the group coordinator, so a grouped speaker stays in its group', async () => {
		const coordinator = fakeDevice('A', 'Kitchen')
		const member = fakeDevice('B', 'Office')
		member.Coordinator = coordinator
		member.IsCoordinator = false

		await run(fakeContext([coordinator, member]), ActionId.LoadStreamUri, {
			device: 'B',
			streamUri: uri,
			autoplay: true,
		})

		expect(coordinator.SetAVTransportURI).toHaveBeenCalledWith(uri)
		expect(coordinator.Play).toHaveBeenCalledOnce()
		expect(member.SetAVTransportURI).not.toHaveBeenCalled()
		expect(member.Play).not.toHaveBeenCalled()
	})

	it('uses the manual metadata on the coordinator when it is given', async () => {
		const coordinator = fakeDevice('A', 'Kitchen')
		const member = fakeDevice('B', 'Office')
		member.Coordinator = coordinator

		await run(fakeContext([coordinator, member]), ActionId.LoadStreamUri, {
			device: 'B',
			streamUri: uri,
			streamMetadata: '<DIDL-Lite/>',
			autoplay: false,
		})

		expect(coordinator.AVTransportService.SetAVTransportURI).toHaveBeenCalledWith({
			InstanceID: 0,
			CurrentURI: uri,
			CurrentURIMetaData: '<DIDL-Lite/>',
		})
		expect(member.AVTransportService.SetAVTransportURI).not.toHaveBeenCalled()
		expect(coordinator.Play).not.toHaveBeenCalled()
	})
})

describe('basic playback actions', () => {
	const resolved = (): ReturnType<typeof vi.fn> => vi.fn().mockResolvedValue(undefined)
	const playbackDevice = () =>
		withMocks(fakeDevice('A', 'Kitchen'), {
			Pause: resolved(),
			TogglePlayback: resolved(),
			Next: resolved(),
			Previous: resolved(),
			RenderingControlService: { SetMute: resolved(), GetVolume: resolved() },
		})

	it('plays, pauses and toggles playback', async () => {
		const device = playbackDevice()
		const ctx = fakeContext([device])
		await run(ctx, ActionId.PlayPause, { device: 'A', mode: 'play' })
		await run(ctx, ActionId.PlayPause, { device: 'A', mode: 'pause' })
		await run(ctx, ActionId.PlayPause, { device: 'A', mode: 'toggle' })

		expect(device.Play).toHaveBeenCalledOnce()
		expect(device.Pause).toHaveBeenCalledOnce()
		expect(device.TogglePlayback).toHaveBeenCalledOnce()
	})

	it('skips to the next and previous track', async () => {
		const device = playbackDevice()
		const ctx = fakeContext([device])
		await run(ctx, ActionId.NextTrack, { device: 'A' })
		await run(ctx, ActionId.PreviousTrack, { device: 'A' })

		expect(device.Next).toHaveBeenCalledOnce()
		expect(device.Previous).toHaveBeenCalledOnce()
	})

	it.each([
		['Play', ActionId.PlayPause, { mode: 'play' }, 'Play'],
		['NextTrack', ActionId.NextTrack, {}, 'Next'],
		['PreviousTrack', ActionId.PreviousTrack, {}, 'Previous'],
	])('reports a failed %s with a readable message', async (_name, id, options, method) => {
		const device = playbackDevice()
		;(device as unknown as Record<string, ReturnType<typeof vi.fn>>)[method].mockRejectedValue(new Error('boom'))
		await expect(run(fakeContext([device]), id, { device: 'A', ...options })).rejects.toThrow('failed: Error: boom')
	})

	describe('mute', () => {
		const mutedAfter = async (muted: string, current: boolean): Promise<boolean> => {
			const device = playbackDevice()
			device.Muted = current
			await run(fakeContext([device]), ActionId.Mute, { device: 'A', muted })
			return device.RenderingControlService.SetMute.mock.calls[0][0].DesiredMute as boolean
		}

		it('mutes and unmutes', async () => {
			expect(await mutedAfter('mute', false)).toBe(true)
			expect(await mutedAfter('unmute', true)).toBe(false)
		})

		it('toggles from the current state', async () => {
			expect(await mutedAfter('toggle', false)).toBe(true)
			expect(await mutedAfter('toggle', true)).toBe(false)
		})
	})
})

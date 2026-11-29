import { describe, expect, it, vi } from 'vitest'
import { ActionId, GetActionsList } from '../actions.js'
import type { LibAlarm, LibTrack } from '../sonos-context.js'
import { fakeContext, fakeDevice, runAction, withMocks } from './helpers.js'

const resolved = (value?: unknown): ReturnType<typeof vi.fn> => vi.fn().mockResolvedValue(value)

function libraryDevice() {
	return withMocks(fakeDevice('A', 'Kitchen'), {
		AVTransportService: {
			SetAVTransportURI: resolved(),
			AddURIToQueue: resolved(),
			RemoveAllTracksFromQueue: resolved(),
			ConfigureSleepTimer: resolved(),
			SnoozeAlarm: resolved(),
		},
		AlarmClockService: { PatchAlarm: resolved() },
		GetQueue: resolved({ TotalMatches: 0 }),
		SwitchToQueue: resolved(),
		SeekTrack: resolved(),
	})
}

const track = (item: Partial<LibTrack>): LibTrack => item
const stream = track({ Title: 'Jazz FM', TrackUri: 'x-sonosapi-stream:s123', ResMD: '<radio/>' })
const album = track({ Title: 'Morning Mix', TrackUri: 'x-rincon-cpcontainer:abc', ResMD: '<album/>' })

describe('favourites and radio stations', () => {
	it('loads a stream directly and plays it', async () => {
		const device = libraryDevice()
		await runAction(fakeContext([device], { favourites: [stream] }), ActionId.PlayFavourite, {
			device: 'A',
			favourite: 'Jazz FM',
		})

		expect(device.AVTransportService.SetAVTransportURI).toHaveBeenCalledWith({
			InstanceID: 0,
			CurrentURI: 'x-sonosapi-stream:s123',
			CurrentURIMetaData: '<radio/>',
		})
		expect(device.AVTransportService.AddURIToQueue).not.toHaveBeenCalled()
		expect(device.Play).toHaveBeenCalledOnce()
	})

	it('replaces the queue with a container such as an album, then plays from the start', async () => {
		const device = libraryDevice()

		await runAction(fakeContext([device], { favourites: [album] }), ActionId.PlayFavourite, {
			device: 'A',
			favourite: 'Morning Mix',
		})

		expect(device.SeekTrack).toHaveBeenCalledWith(1)
		const order = [device.AVTransportService.AddURIToQueue, device.SwitchToQueue, device.SeekTrack, device.Play].map(
			(mock) => mock.mock.invocationCallOrder[0],
		)
		expect(order).toEqual([...order].sort((x, y) => x - y))
		expect(device.AVTransportService.AddURIToQueue).toHaveBeenCalledWith({
			InstanceID: 0,
			EnqueuedURI: 'x-rincon-cpcontainer:abc',
			EnqueuedURIMetaData: '<album/>',
			DesiredFirstTrackNumberEnqueued: 0,
			EnqueueAsNext: false,
		})
	})

	it('clears an existing queue first', async () => {
		const device = libraryDevice()
		device.GetQueue.mockResolvedValue({ TotalMatches: 4 })
		await runAction(fakeContext([device], { favourites: [album] }), ActionId.PlayFavourite, {
			device: 'A',
			favourite: 'Morning Mix',
		})
		expect(device.AVTransportService.RemoveAllTracksFromQueue).toHaveBeenCalledOnce()
	})

	describe('finding the item by name', () => {
		const favourites = [stream, album]
		const play = async (name: string): Promise<ReturnType<typeof libraryDevice>> => {
			const device = libraryDevice()
			await runAction(fakeContext([device], { favourites }), ActionId.PlayFavourite, { device: 'A', favourite: name })
			return device
		}

		it('ignores case and surrounding spaces', async () => {
			const device = await play('  jazz fm ')
			expect(device.AVTransportService.SetAVTransportURI).toHaveBeenCalledOnce()
		})

		it('accepts part of a name', async () => {
			const device = await play('morning')
			expect(device.AVTransportService.AddURIToQueue).toHaveBeenCalledOnce()
		})

		it('prefers an exact match over a partial one', async () => {
			const device = libraryDevice()
			const items = [track({ Title: 'Jazz FM Extra', TrackUri: 'x-sonosapi-stream:other' }), stream]
			await runAction(fakeContext([device], { favourites: items }), ActionId.PlayFavourite, {
				device: 'A',
				favourite: 'jazz fm',
			})
			expect(device.AVTransportService.SetAVTransportURI).toHaveBeenCalledWith(
				expect.objectContaining({ CurrentURI: 'x-sonosapi-stream:s123' }),
			)
		})

		it.each(['nothing like it', '', '   '])('reports no match for %j', async (name) => {
			await expect(play(name)).rejects.toThrow('no favourite matching')
		})
	})

	it('reports an item which has no playable address', async () => {
		const device = libraryDevice()
		const broken = track({ Title: 'Broken' })
		await expect(
			runAction(fakeContext([device], { favourites: [broken] }), ActionId.PlayFavourite, {
				device: 'A',
				favourite: 'Broken',
			}),
		).rejects.toThrow("'Broken' has no playable URI")
	})

	it('plays radio stations, and says so when one cannot be found', async () => {
		const device = libraryDevice()
		const ctx = fakeContext([device], { radioStations: [stream] })

		await runAction(ctx, ActionId.PlayRadioStation, { device: 'A', station: 'jazz' })
		expect(device.Play).toHaveBeenCalledOnce()

		await expect(runAction(ctx, ActionId.PlayRadioStation, { device: 'A', station: 'rock' })).rejects.toThrow(
			'no station matching',
		)
	})

	it('offers the loaded favourites to choose from', () => {
		const definition = GetActionsList(fakeContext([libraryDevice()], { favourites: [stream, album, track({})] }))[
			ActionId.PlayFavourite
		]
		const picker = definition?.options.find((o) => o.id === 'favourite') as {
			choices: { id: string }[]
			default: string
		}

		expect(picker.choices.map((c) => c.id)).toEqual(['Jazz FM', 'Morning Mix'])
		expect(picker.default).toBe('Jazz FM')
	})

	it('reloads the lists when asked to refresh', async () => {
		const ctx = fakeContext([libraryDevice()])
		await runAction(ctx, ActionId.RefreshLists, {})
		expect(ctx.refresh).toHaveBeenCalledOnce()
	})
})

describe('sleep timer', () => {
	it('sets the timer in h:mm:ss', async () => {
		const device = libraryDevice()
		await runAction(fakeContext([device]), ActionId.SleepTimer, { device: 'A', mode: 'set', minutes: 90 })
		expect(device.AVTransportService.ConfigureSleepTimer).toHaveBeenCalledWith({
			InstanceID: 0,
			NewSleepTimerDuration: '1:30:00',
		})
	})

	it('cancels the timer with an empty duration', async () => {
		const device = libraryDevice()
		await runAction(fakeContext([device]), ActionId.SleepTimer, { device: 'A', mode: 'cancel' })
		expect(device.AVTransportService.ConfigureSleepTimer).toHaveBeenCalledWith({
			InstanceID: 0,
			NewSleepTimerDuration: '',
		})
	})
})

describe('alarms', () => {
	const alarm = { ID: 7, StartLocalTime: '07:00:00', Recurrence: 'DAILY', RoomUUID: 'A' } as unknown as LibAlarm

	it('turns an alarm on or off, then reloads the lists', async () => {
		const device = libraryDevice()
		const ctx = fakeContext([device], { alarms: [alarm] })

		await runAction(ctx, ActionId.AlarmEnabled, { alarm: 7, enabled: 'disable' })
		expect(device.AlarmClockService.PatchAlarm).toHaveBeenCalledWith({ ID: 7, Enabled: false })
		expect(ctx.refresh).toHaveBeenCalledOnce()

		await runAction(ctx, ActionId.AlarmEnabled, { alarm: 7, enabled: 'enable' })
		expect(device.AlarmClockService.PatchAlarm).toHaveBeenLastCalledWith({ ID: 7, Enabled: true })
	})

	it('names the room of each alarm in the list', () => {
		const definition = GetActionsList(fakeContext([libraryDevice()], { alarms: [alarm] }))[ActionId.AlarmEnabled]
		const picker = definition?.options.find((o) => o.id === 'alarm') as { choices: { label: string }[] }
		expect(picker.choices[0].label).toBe('07:00:00 DAILY - Kitchen (#7)')
	})

	it('snoozes a sounding alarm', async () => {
		const device = libraryDevice()
		await runAction(fakeContext([device]), ActionId.SnoozeAlarm, { device: 'A', minutes: 9 })
		expect(device.AVTransportService.SnoozeAlarm).toHaveBeenCalledWith({ InstanceID: 0, Duration: '0:09:00' })
	})

	it('reports a failure to change an alarm', async () => {
		const device = libraryDevice()
		device.AlarmClockService.PatchAlarm.mockRejectedValue(new Error('gone'))
		await expect(
			runAction(fakeContext([device]), ActionId.AlarmEnabled, { alarm: 7, enabled: 'enable' }),
		).rejects.toThrow('Sonos: Alarm failed: gone')
	})
})

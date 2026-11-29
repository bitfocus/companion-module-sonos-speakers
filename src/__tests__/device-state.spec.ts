import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DeviceStateStore, getGroupMembers, selectDevices } from '../device-state.js'
import { asDevice, fakeDevice, fakeManager } from './helpers.js'

describe('selectDevices', () => {
	const a = fakeDevice('A', 'Kitchen')
	const b = fakeDevice('B', 'Office')
	const manager = fakeManager([a, b])

	it('returns every speaker when none is chosen', () => {
		expect(selectDevices(manager, undefined).map((d) => d.Uuid)).toEqual(['A', 'B'])
	})

	it('returns only the chosen speaker', () => {
		expect(selectDevices(manager, 'B').map((d) => d.Uuid)).toEqual(['B'])
	})

	it('returns nothing for a speaker which does not exist', () => {
		expect(selectDevices(manager, 'Z')).toEqual([])
	})
})

describe('getGroupMembers', () => {
	it('returns the speakers sharing a coordinator, including the speaker itself', () => {
		const coordinator = fakeDevice('A', 'Kitchen')
		const member = fakeDevice('B', 'Office')
		const alone = fakeDevice('C', 'Garage')
		member.Coordinator = coordinator
		const manager = fakeManager([coordinator, member, alone])

		expect(getGroupMembers(manager, asDevice(member)).map((d) => d.Uuid)).toEqual(['A', 'B'])
		expect(getGroupMembers(manager, asDevice(alone)).map((d) => d.Uuid)).toEqual(['C'])
	})
})

describe('DeviceStateStore', () => {
	beforeEach(() => {
		vi.useFakeTimers()
		vi.setSystemTime(1000)
	})
	afterEach(() => {
		vi.useRealTimers()
	})

	describe('volume', () => {
		it('uses the polled volume when no event has arrived', () => {
			const device = fakeDevice('A')
			device.Volume = undefined
			const store = new DeviceStateStore()
			store.setPolled('A', { volume: 30 })
			expect(store.volume(asDevice(device))).toBe(30)
		})

		it('prefers a volume pushed by an event over an older poll', () => {
			const device = fakeDevice('A', 'Kitchen', 40)
			const store = new DeviceStateStore()
			store.setPolled('A', { volume: 30 })
			vi.setSystemTime(2000)
			store.noteEvent('A', 'rendering')
			expect(store.volume(asDevice(device))).toBe(40)
		})

		it('goes back to polling when events stop arriving', () => {
			const device = fakeDevice('A', 'Kitchen', 40)
			const store = new DeviceStateStore()
			store.noteEvent('A', 'rendering')
			vi.setSystemTime(3000)
			store.setPolled('A', { volume: 30 })
			expect(store.volume(asDevice(device))).toBe(30)
		})

		it('reports full volume for speakers with a fixed volume', () => {
			const device = fakeDevice('A', 'Port', 12)
			const store = new DeviceStateStore()
			store.setPolled('A', { volume: 12, fixedVolume: true })
			expect(store.volume(asDevice(device))).toBe(100)
			expect(store.isFixedVolume(asDevice(device))).toBe(true)
		})
	})

	describe('setPolled', () => {
		it('reports whether anything changed', () => {
			const store = new DeviceStateStore()
			expect(store.setPolled('A', { volume: 30 })).toBe(true)
			expect(store.setPolled('A', { volume: 30 })).toBe(false)
			expect(store.setPolled('A', { volume: 31 })).toBe(true)
		})
	})

	describe('group state', () => {
		it('reads transport state and track from the coordinator for every member of the group', () => {
			const coordinator = fakeDevice('A')
			const member = fakeDevice('B')
			member.Coordinator = coordinator
			coordinator.CurrentTransportState = 'PLAYING'
			const store = new DeviceStateStore()
			store.setTrack('A', { Title: 'Song' })

			expect(store.transportState(asDevice(member))).toBe('PLAYING')
			expect(store.track(asDevice(member))).toEqual({ Title: 'Song' })
		})

		it('falls back to the polled transport state and track URI', () => {
			const device = fakeDevice('A')
			const store = new DeviceStateStore()
			store.setPolled('A', { transportState: 'PAUSED_PLAYBACK', trackUri: 'x-file:song' })
			expect(store.transportState(asDevice(device))).toBe('PAUSED_PLAYBACK')
			expect(store.trackUri(asDevice(device))).toBe('x-file:song')
		})

		it('forgets a track which was cleared', () => {
			const store = new DeviceStateStore()
			store.setTrack('A', { Title: 'Song' })
			store.setTrack('A', undefined)
			expect(store.track(asDevice(fakeDevice('A')))).toBeUndefined()
		})

		it('forgets everything when cleared', () => {
			const device = fakeDevice('A')
			device.Volume = undefined
			const store = new DeviceStateStore()
			store.setPolled('A', { volume: 30 })
			store.setTrack('A', { Title: 'Song' })
			store.clear()
			expect(store.volume(asDevice(device))).toBeUndefined()
			expect(store.track(asDevice(device))).toBeUndefined()
		})
	})

	describe('playMode', () => {
		const modeOf = (playMode: string | undefined) => {
			const device = fakeDevice('A')
			device.CurrentPlayMode = playMode
			return new DeviceStateStore().playMode(asDevice(device))
		}

		it.each([
			['NORMAL', false, 'off'],
			['REPEAT_ALL', false, 'all'],
			['REPEAT_ONE', false, 'one'],
			['SHUFFLE_NOREPEAT', true, 'off'],
			['SHUFFLE', true, 'all'],
			['SHUFFLE_REPEAT_ONE', true, 'one'],
		])('reads %s as shuffle %s and repeat %s', (mode, shuffle, repeat) => {
			expect(modeOf(mode)).toEqual({ shuffle, repeat })
		})

		it('is unknown until a play mode has been read', () => {
			expect(modeOf(undefined)).toBeUndefined()
		})
	})
})

describe('track progress', () => {
	beforeEach(() => {
		vi.useFakeTimers()
		vi.setSystemTime(1_000_000)
	})
	afterEach(() => {
		vi.useRealTimers()
	})

	const speaker = (transport: string | undefined) => {
		const device = fakeDevice('A', 'Kitchen')
		device.CurrentTransportState = transport
		return device
	}

	it('is unknown until a position has been read', () => {
		expect(new DeviceStateStore().progress(asDevice(speaker('PLAYING')))).toBeUndefined()
	})

	it.each([0, -1, Number.NaN])('is unknown for a track with a length of %s, such as a radio stream', (duration) => {
		const store = new DeviceStateStore()
		store.setPosition('A', 30, duration)
		expect(store.progress(asDevice(speaker('PLAYING')))).toBeUndefined()
	})

	it('says where the track is, how long it is and how much is left', () => {
		const store = new DeviceStateStore()
		store.setPosition('A', 60, 240)
		expect(store.progress(asDevice(speaker('PAUSED_PLAYBACK')))).toEqual({
			position: 60,
			duration: 240,
			remaining: 180,
			fraction: 0.25,
		})
	})

	it('moves on with the time while the track is playing, between readings', () => {
		const store = new DeviceStateStore()
		store.setPosition('A', 60, 240)

		vi.setSystemTime(1_000_000 + 30_000)
		expect(store.progress(asDevice(speaker('PLAYING')))).toMatchObject({
			position: 90,
			remaining: 150,
			fraction: 0.375,
		})
	})

	it.each(['PAUSED_PLAYBACK', 'STOPPED', 'TRANSITIONING', undefined])(
		'stays where it was while the state is %s',
		(state) => {
			const store = new DeviceStateStore()
			store.setPosition('A', 60, 240)

			vi.setSystemTime(1_000_000 + 30_000)
			expect(store.progress(asDevice(speaker(state)))?.position).toBe(60)
		},
	)

	it('never goes past the end of the track', () => {
		const store = new DeviceStateStore()
		store.setPosition('A', 200, 240)

		vi.setSystemTime(1_000_000 + 1_000_000)
		expect(store.progress(asDevice(speaker('PLAYING')))).toMatchObject({ position: 240, remaining: 0, fraction: 1 })
	})

	it('starts again from a new reading', () => {
		const store = new DeviceStateStore()
		store.setPosition('A', 60, 240)
		vi.setSystemTime(1_000_000 + 30_000)
		store.setPosition('A', 10, 300)

		expect(store.progress(asDevice(speaker('PAUSED_PLAYBACK')))).toMatchObject({ position: 10, duration: 300 })
	})

	it('is read from the coordinator for every speaker in the group', () => {
		const coordinator = speaker('PAUSED_PLAYBACK')
		const member = fakeDevice('B', 'Office')
		member.Coordinator = coordinator
		const store = new DeviceStateStore()
		store.setPosition('A', 60, 240)

		expect(store.progress(asDevice(member))).toMatchObject({ position: 60, duration: 240 })
	})

	it('is forgotten when the store is cleared', () => {
		const store = new DeviceStateStore()
		store.setPosition('A', 60, 240)
		store.clear()
		expect(store.progress(asDevice(speaker('PAUSED_PLAYBACK')))).toBeUndefined()
	})

	it('can be forgotten for one speaker, when its position can no longer be known', () => {
		const store = new DeviceStateStore()
		store.setPosition('A', 60, 240)
		store.forgetPosition('A')
		expect(store.progress(asDevice(speaker('PAUSED_PLAYBACK')))).toBeUndefined()
	})
})

describe('track progress when the play state changes', () => {
	beforeEach(() => {
		vi.useFakeTimers()
		vi.setSystemTime(1_000_000)
	})
	afterEach(() => {
		vi.useRealTimers()
	})

	const secondsLater = (seconds: number): void => {
		vi.setSystemTime(1_000_000 + seconds * 1000)
	}
	const positionOf = (store: DeviceStateStore, device: ReturnType<typeof fakeDevice>): number | undefined =>
		store.progress(asDevice(device))?.position

	it('stops where the track was paused, instead of going back to where it was last read', () => {
		const device = fakeDevice('A')
		device.CurrentTransportState = 'PLAYING'
		const store = new DeviceStateStore()
		store.setPosition('A', 60, 240, true)

		secondsLater(30)
		expect(positionOf(store, device)).toBe(90)

		secondsLater(40)
		device.CurrentTransportState = 'PAUSED_PLAYBACK'
		expect(positionOf(store, device)).toBe(100)

		secondsLater(100)
		expect(positionOf(store, device)).toBe(100)
	})

	it('carries on from where it was paused, without counting the time it was paused for', () => {
		const device = fakeDevice('A')
		device.CurrentTransportState = 'PLAYING'
		const store = new DeviceStateStore()
		store.setPosition('A', 60, 240, true)

		secondsLater(40)
		device.CurrentTransportState = 'PAUSED_PLAYBACK'
		expect(positionOf(store, device)).toBe(100)

		// Ten minutes later, when it is played again
		secondsLater(40 + 600)
		device.CurrentTransportState = 'PLAYING'
		expect(positionOf(store, device)).toBe(100)

		secondsLater(40 + 600 + 10)
		expect(positionOf(store, device)).toBe(110)
	})

	it('does not count time as played from a reading which was taken while paused', () => {
		const device = fakeDevice('A')
		device.CurrentTransportState = 'PAUSED_PLAYBACK'
		const store = new DeviceStateStore()
		store.setPosition('A', 60, 240, false)

		secondsLater(30)
		device.CurrentTransportState = 'PLAYING'
		expect(positionOf(store, device)).toBe(60)

		secondsLater(40)
		expect(positionOf(store, device)).toBe(70)
	})

	it('keeps counting while the state stays the same', () => {
		const device = fakeDevice('A')
		device.CurrentTransportState = 'PLAYING'
		const store = new DeviceStateStore()
		store.setPosition('A', 60, 240, true)

		for (const seconds of [10, 20, 30]) {
			secondsLater(seconds)
			expect(positionOf(store, device)).toBe(60 + seconds)
		}
	})

	it('never goes past the end of the track after a pause and a long wait', () => {
		const device = fakeDevice('A')
		device.CurrentTransportState = 'PLAYING'
		const store = new DeviceStateStore()
		store.setPosition('A', 200, 240, true)

		secondsLater(20)
		device.CurrentTransportState = 'PAUSED_PLAYBACK'
		expect(positionOf(store, device)).toBe(220)
		secondsLater(100_000)
		expect(positionOf(store, device)).toBe(220)
	})
})

describe('track positions which could not be read', () => {
	const speaker = (): ReturnType<typeof fakeDevice> => {
		const device = fakeDevice('A')
		device.CurrentTransportState = 'PAUSED_PLAYBACK'
		return device
	}

	it('are kept for one failed reading, as a speaker may just have been slow', () => {
		const store = new DeviceStateStore()
		store.setPosition('A', 60, 240, false)
		store.missPosition('A')
		expect(store.progress(asDevice(speaker()))).toBeDefined()
	})

	it('are forgotten after two in a row, as the position can then no longer be trusted', () => {
		const store = new DeviceStateStore()
		store.setPosition('A', 60, 240, false)
		store.missPosition('A')
		store.missPosition('A')
		expect(store.progress(asDevice(speaker()))).toBeUndefined()
	})

	it('start being counted again after a reading which worked', () => {
		const store = new DeviceStateStore()
		store.setPosition('A', 60, 240, false)
		store.missPosition('A')
		store.setPosition('A', 61, 240, false)
		store.missPosition('A')
		expect(store.progress(asDevice(speaker()))).toBeDefined()
	})

	it('are not counted for a speaker with no position to lose', () => {
		const store = new DeviceStateStore()
		expect(() => store.missPosition('A')).not.toThrow()
	})
})

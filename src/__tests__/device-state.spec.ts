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

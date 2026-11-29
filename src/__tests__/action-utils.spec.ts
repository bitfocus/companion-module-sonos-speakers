import { describe, expect, it, vi } from 'vitest'
import {
	clearQueue,
	failed,
	formatClock,
	formatDuration,
	getOptBool,
	getOptInt,
	getOptSeconds,
	getOptString,
	parseDuration,
	resolveOnOffToggle,
} from '../action-utils.js'
import type { SonosDevice } from '@svrooij/sonos'

/** An action event carrying just the given options, typed loosely as the readers accept any option set */
function event(options: Record<string, unknown>): never {
	return { options } as never
}

describe('getOptSeconds', () => {
	it.each([undefined, null, ''])('treats %j as 0, for actions saved before the option existed', (value) => {
		expect(getOptSeconds(event({ fade: value }), 'fade')).toBe(0)
	})

	it('keeps fractions of a second', () => {
		expect(getOptSeconds(event({ fade: 2.5 }), 'fade')).toBe(2.5)
		expect(getOptSeconds(event({ fade: '1.5' }), 'fade')).toBe(1.5)
	})

	it.each([-1, 'abc', NaN])('rejects %j', (value) => {
		expect(() => getOptSeconds(event({ fade: value }), 'fade')).toThrow("Invalid option 'fade'")
	})
})

describe('option readers', () => {
	it('rounds integers and rejects non-numbers', () => {
		expect(getOptInt(event({ n: 4.6 }), 'n')).toBe(5)
		expect(() => getOptInt(event({ n: 'x' }), 'n')).toThrow("Invalid option 'n'")
	})

	it('only accepts real strings and booleans', () => {
		expect(getOptString(event({ s: 'hi' }), 's')).toBe('hi')
		expect(getOptString(event({ s: 3 }), 's')).toBe('')
		expect(getOptBool(event({ b: true }), 'b')).toBe(true)
		expect(getOptBool(event({ b: 'true' }), 'b')).toBe(false)
	})
})

describe('resolveOnOffToggle', () => {
	it('uses the chosen state without reading the speaker', async () => {
		const read = vi.fn()
		expect(await resolveOnOffToggle(event({ mode: 'on' }), read)).toBe(true)
		expect(await resolveOnOffToggle(event({ mode: 'off' }), read)).toBe(false)
		expect(read).not.toHaveBeenCalled()
	})

	it('flips the current state when toggling', async () => {
		expect(await resolveOnOffToggle(event({ mode: 'toggle' }), () => true)).toBe(false)
		expect(await resolveOnOffToggle(event({ mode: 'toggle' }), async () => false)).toBe(true)
	})
})

describe('durations', () => {
	it('formats seconds as h:mm:ss', () => {
		expect(formatDuration(0)).toBe('0:00:00')
		expect(formatDuration(65)).toBe('0:01:05')
		expect(formatDuration(3725)).toBe('1:02:05')
	})

	it('never formats a negative time', () => {
		expect(formatDuration(-30)).toBe('0:00:00')
	})

	it('parses h:mm:ss back to seconds', () => {
		expect(parseDuration('1:02:05')).toBe(3725)
		expect(parseDuration(formatDuration(4321))).toBe(4321)
	})

	it.each(['', 'NOT_IMPLEMENTED', '1:02', '1:xx:05'])('parses %j as 0', (value) => {
		expect(parseDuration(value)).toBe(0)
	})
})

describe('failed', () => {
	it('throws a readable message from an Error or any other value', () => {
		expect(() => failed('Stop')(new Error('boom'))).toThrow('Sonos: Stop failed: boom')
		expect(() => failed('Stop')('boom')).toThrow('Sonos: Stop failed: boom')
	})
})

describe('clearQueue', () => {
	function deviceWithQueue(total: number | undefined) {
		const remove = vi.fn().mockResolvedValue(undefined)
		const coordinator = {
			GetQueue:
				total === undefined
					? vi.fn().mockRejectedValue(new Error('no'))
					: vi.fn().mockResolvedValue({ TotalMatches: total }),
			AVTransportService: { RemoveAllTracksFromQueue: remove },
		}
		return { device: { Coordinator: coordinator } as unknown as SonosDevice, remove }
	}

	it('leaves an already empty queue alone, as Sonos reports an error for that', async () => {
		const { device, remove } = deviceWithQueue(0)
		await clearQueue(device)
		expect(remove).not.toHaveBeenCalled()
	})

	it('clears a queue with tracks in it', async () => {
		const { device, remove } = deviceWithQueue(3)
		await clearQueue(device)
		expect(remove).toHaveBeenCalledOnce()
	})

	it('still tries to clear when the queue cannot be read', async () => {
		const { device, remove } = deviceWithQueue(undefined)
		await clearQueue(device)
		expect(remove).toHaveBeenCalledOnce()
	})
})

describe('formatClock', () => {
	it.each([
		[0, '0:00'],
		[5, '0:05'],
		[65, '1:05'],
		[600, '10:00'],
		[3599, '59:59'],
		[3600, '1:00:00'],
		[3725, '1:02:05'],
	])('shows %s seconds as %s', (seconds, expected) => {
		expect(formatClock(seconds)).toBe(expected)
	})

	it('drops the part of a second, as a clock does', () => {
		expect(formatClock(59.9)).toBe('0:59')
	})

	it('never shows a time below zero', () => {
		expect(formatClock(-3)).toBe('0:00')
	})
})

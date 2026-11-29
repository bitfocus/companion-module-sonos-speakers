import { describe, expect, it } from 'vitest'
import type { TrackProgress } from '../device-state.js'
import { PROGRESS_VIEWS, ProgressViewStore, formatRemaining, percentPlayed, progressText } from '../progress-view.js'

/** A minute and five seconds into a track of four minutes */
const PROGRESS: TrackProgress = { position: 65.4, duration: 240, remaining: 174.6, fraction: 65.4 / 240 }

describe('progressText', () => {
	it.each([
		['remaining', '-2:55'],
		['elapsed', '1:05'],
		['duration', '4:00'],
		['percent', '27%'],
	] as const)('shows the %s as %s', (view, expected) => {
		expect(progressText(view, PROGRESS)).toBe(expected)
	})

	it.each(PROGRESS_VIEWS)('shows dashes for the %s when the length of the track is not known', (view) => {
		expect(progressText(view, undefined)).toBe('--:--')
	})

	it('shows an hour or more as hours, minutes and seconds', () => {
		const long: TrackProgress = { position: 3725, duration: 7200, remaining: 3475, fraction: 3725 / 7200 }
		expect(progressText('elapsed', long)).toBe('1:02:05')
		expect(progressText('duration', long)).toBe('2:00:00')
		expect(progressText('remaining', long)).toBe('-57:55')
	})

	it('shows a finished track as 100% with nothing left', () => {
		const done: TrackProgress = { position: 240, duration: 240, remaining: 0, fraction: 1 }
		expect(progressText('percent', done)).toBe('100%')
		expect(progressText('remaining', done)).toBe('0:00')
	})
})

describe('percentPlayed', () => {
	const at = (position: number, duration: number): TrackProgress => ({
		position,
		duration,
		remaining: duration - position,
		fraction: position / duration,
	})

	it.each([
		[0, 240, 0],
		[65, 240, 27],
		[120, 240, 50],
		// Not 100 while there is still some of the track left, even if it is only half a second
		[239.6, 240, 99],
		[239.99, 240, 99],
		[240, 240, 100],
		// 0.29 is a little under 29% in floating point, which must not take a whole percent off
		[87, 300, 29],
		[29, 100, 29],
		[57, 100, 57],
	])('is %s of %s seconds in as %s percent, rounded down', (position, duration, expected) => {
		expect(percentPlayed(at(position, duration))).toBe(expected)
	})
})

describe('formatRemaining', () => {
	it('shows nothing left without a minus sign', () => {
		expect(formatRemaining(0)).toBe('0:00')
	})

	it('shows any time left, however little, with one', () => {
		expect(formatRemaining(0.3)).toBe('-0:01')
	})

	it('rounds the time left up, so it adds up with the position, which is rounded down', () => {
		expect(formatRemaining(174.6)).toBe('-2:55')
		expect(formatRemaining(175)).toBe('-2:55')
		expect(formatRemaining(175.1)).toBe('-2:56')
	})
})

describe('ProgressViewStore', () => {
	it('starts by showing the time left', () => {
		expect(new ProgressViewStore().get('A')).toBe('remaining')
	})

	it('goes through the views in turn, and round to the start again', () => {
		const store = new ProgressViewStore()
		expect([store.cycle('A'), store.cycle('A'), store.cycle('A'), store.cycle('A'), store.cycle('A')]).toEqual([
			'elapsed',
			'duration',
			'percent',
			'remaining',
			'elapsed',
		])
		expect(store.get('A')).toBe('elapsed')
	})

	it('can be set to a view', () => {
		const store = new ProgressViewStore()
		store.set('A', 'percent')
		expect(store.get('A')).toBe('percent')
		expect(store.cycle('A')).toBe('remaining')
	})

	it('is kept separately for each speaker', () => {
		const store = new ProgressViewStore()
		store.cycle('A')
		expect(store.get('A')).toBe('elapsed')
		expect(store.get('B')).toBe('remaining')
	})

	it('is forgotten when cleared', () => {
		const store = new ProgressViewStore()
		store.cycle('A')
		store.clear()
		expect(store.get('A')).toBe('remaining')
	})
})

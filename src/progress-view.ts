import { formatClock } from './action-utils.js'
import type { TrackProgress } from './device-state.js'

/** What a track progress button can show, in the order that pressing it goes through them */
export const PROGRESS_VIEWS = ['remaining', 'elapsed', 'duration', 'percent'] as const

export type ProgressView = (typeof PROGRESS_VIEWS)[number]

export const PROGRESS_VIEW_LABELS: Record<ProgressView, string> = {
	remaining: 'Time left',
	elapsed: 'Time played',
	duration: 'Length of the track',
	percent: 'Percent played',
}

export function isProgressView(value: unknown): value is ProgressView {
	return PROGRESS_VIEWS.some((view) => view === value)
}

/**
 * The time left, such as `-2:55`, or `0:00` when there is none. It is rounded up where the time played is
 * rounded down, so the two add up.
 */
export function formatRemaining(seconds: number): string {
	const whole = Math.ceil(seconds)
	return whole > 0 ? `-${formatClock(whole)}` : formatClock(0)
}

/**
 * How many percent of the track has been played, rounded down so it is only 100 once the track is over.
 * The small amount added keeps a result such as 28.999999999999996, which is really 29, from losing a percent.
 */
export function percentPlayed(progress: TrackProgress): number {
	return Math.min(100, Math.floor((progress.position * 100) / progress.duration + 1e-9))
}

/** The text to show for a view of the progress, or dashes when the length of the track is not known */
export function progressText(view: ProgressView, progress: TrackProgress | undefined): string {
	if (!progress) return '--:--'
	switch (view) {
		case 'remaining':
			return formatRemaining(progress.remaining)
		case 'elapsed':
			return formatClock(progress.position)
		case 'duration':
			return formatClock(progress.duration)
		case 'percent':
			return `${percentPlayed(progress)}%`
	}
}

/**
 * Which view of the progress each speaker is showing. Buttons cannot remember anything themselves, so this is
 * kept for the speaker, and the buttons for a speaker which follow it all show the same.
 */
export class ProgressViewStore {
	private readonly views = new Map<string, ProgressView>()

	public get(uuid: string): ProgressView {
		return this.views.get(uuid) ?? PROGRESS_VIEWS[0]
	}

	public set(uuid: string, view: ProgressView): void {
		this.views.set(uuid, view)
	}

	/** Move on to the next view, and back to the first after the last. Returns the view now shown. */
	public cycle(uuid: string): ProgressView {
		const next = PROGRESS_VIEWS[(PROGRESS_VIEWS.indexOf(this.get(uuid)) + 1) % PROGRESS_VIEWS.length]
		this.set(uuid, next)
		return next
	}

	public clear(): void {
		this.views.clear()
	}
}

import type { Track } from './device-state.js'

/** What a track information button can show about the track playing */
export const TRACK_INFO_VIEWS = ['track_album', 'track_artist', 'track', 'album', 'artist'] as const

export type TrackInfoView = (typeof TRACK_INFO_VIEWS)[number]

export const TRACK_INFO_LABELS: Record<TrackInfoView, string> = {
	track_album: 'Track and album',
	track_artist: 'Track and artist',
	track: 'Track',
	album: 'Album',
	artist: 'Artist',
}

export function isTrackInfoView(value: unknown): value is TrackInfoView {
	return TRACK_INFO_VIEWS.some((view) => view === value)
}

/** The parts of the track to show, one to a line */
function parts(view: TrackInfoView, track: Track): (string | undefined)[] {
	switch (view) {
		case 'track_album':
			return [track.Title, track.Album]
		case 'track_artist':
			return [track.Title, track.Artist]
		case 'track':
			return [track.Title]
		case 'album':
			return [track.Album]
		case 'artist':
			return [track.Artist]
	}
}

/**
 * The text for a button: the parts of the track which are known, one to a line.
 * When none are, `fallback` is used, so the button is not blank.
 */
export function trackInfoText(view: TrackInfoView, track: Track | undefined, fallback: string): string {
	const lines = track ? parts(view, track).filter((line): line is string => Boolean(line)) : []
	return lines.length > 0 ? lines.join('\n') : fallback
}

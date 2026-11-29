import type { MetaDataHelper, SonosDevice, SonosManager } from '@svrooij/sonos'
import type { AlbumArtService } from './album-art.js'
import type { DeviceStateStore } from './device-state.js'
import type { ProgressViewStore } from './progress-view.js'
import type { VolumeFader } from './volume-fade.js'

/** The library's track type, which is not exported from the package root */
export type LibTrack = NonNullable<Parameters<typeof MetaDataHelper.TrackToMetaData>[0]>
export type LibAlarm = Awaited<ReturnType<SonosDevice['AlarmList']>>[number]

/** Everything the action, feedback and preset builders need to know about the Sonos system */
export interface SonosContext {
	manager: SonosManager
	/** The state of the speakers */
	state: DeviceStateStore
	/** Uuid of the only speaker to create presets for, when the module is set to control just one */
	controlOnly: string | undefined
	/** Finds and prepares the album art shown on buttons */
	art: AlbumArtService
	/** What the track progress buttons of each speaker show */
	progressView: ProgressViewStore
	/** Redraw the track progress buttons, after what they show has been changed */
	redrawProgress: () => void
	/** Runs volume fades, one per speaker */
	fader: VolumeFader
	/** Sonos favourites, loaded when connecting */
	favourites: LibTrack[]
	/** TuneIn "My Radio Stations", loaded when connecting */
	radioStations: LibTrack[]
	/** Alarms, loaded when connecting */
	alarms: LibAlarm[]
	/** Reload favourites, radio stations and alarms from the speakers */
	refresh: () => Promise<void>
}

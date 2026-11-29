import type { SonosDevice } from '@svrooij/sonos'
import { ActionId, PlayPauseToggle } from './actions.js'
import { selectDevices } from './device-state.js'
import { PROGRESS_FILL, PROGRESS_TRACK } from './progress-bar.js'
import { FeedbackId, VolumeComparitor } from './feedback.js'
import {
	combineRgb,
	type CompanionPresetDefinitions,
	type CompanionPresetSection,
	type CompanionSimplePresetDefinition,
} from '@companion-module/base'
import type { LibTrack, SonosContext } from './sonos-context.js'
import type { ActionsSchema, ModuleTypes } from './types.js'

type Preset = CompanionSimplePresetDefinition<ModuleTypes>
type PresetFeedback = Preset['feedbacks'][number]
type PresetAction = Preset['steps'][number]['down'][number]

/** The symbols on the play/pause button */
const PLAY_SYMBOL = '▶'
const PAUSE_SYMBOL = '❚❚'

const WHITE = combineRgb(255, 255, 255)
const BLACK = combineRgb(0, 0, 0)

/** Build a simple button which runs a single action when pressed */
function button<K extends ActionId>(
	name: string,
	text: string,
	actionId: K,
	options: ActionsSchema[K]['options'],
	feedbacks: PresetFeedback[] = [],
): Preset {
	return {
		name,
		type: 'simple',
		style: { text, size: 'auto', color: WHITE, bgcolor: BLACK },
		feedbacks,
		steps: [{ down: [{ actionId, options } as PresetAction], up: [] }],
	}
}

function VolumeDelta(device: SonosDevice, delta: number): Preset {
	const deltaStr = delta > 0 ? `+${delta}` : `${delta}`
	return button(
		`${device.Name} Volume ${deltaStr}%`,
		`${device.Name} ${deltaStr}%`,
		ActionId.VolumeDelta,
		{ device: device.Uuid, delta },
		[
			{
				feedbackId: FeedbackId.Volume,
				style: { bgcolor: combineRgb(238, 238, 0), color: BLACK },
				options: { device: device.Uuid, volume: delta > 0 ? 100 : 0, comparitor: VolumeComparitor.Equal },
			},
		],
	)
}

/** A button which toggles playback and shows the album art of what is playing, with the speaker's name over it */
function nowPlaying(device: SonosDevice): Preset {
	const { Name: name, Uuid: uuid } = device
	// No text while it is playing, so only the art shows. The art is dimmed while paused or stopped, and the
	// state is written over it. Without any art, the name of the speaker takes its place.
	const button_ = button(
		`${name} Now playing`,
		'',
		ActionId.PlayPause,
		{ device: uuid, mode: PlayPauseToggle.Toggle },
		[
			{ feedbackId: FeedbackId.AlbumArt, options: { device: uuid, dim: true, name_without_art: true } },
			{
				feedbackId: FeedbackId.Paused,
				style: { text: `${name}\nPAUSED`, color: combineRgb(255, 255, 0) },
				options: { device: uuid },
			},
			{
				feedbackId: FeedbackId.Stopped,
				style: { text: `${name}\nSTOPPED`, color: combineRgb(255, 80, 80) },
				options: { device: uuid },
			},
		],
	)
	return { ...button_, style: { ...button_.style, size: '14' } }
}

/** A button which shows the track and album of what a speaker is playing. It is only for looking at. */
function trackInfo(device: SonosDevice): Preset {
	return {
		name: `${device.Name} Track and album`,
		type: 'simple',
		// The text is set by the feedback
		style: { text: '', size: 'auto', color: WHITE, bgcolor: BLACK },
		feedbacks: [{ feedbackId: FeedbackId.TrackInfo, options: { device: device.Uuid, show: 'track_album' } }],
		steps: [{ down: [], up: [] }],
	}
}

/** A button which shows how far through its track a speaker is, and a time which pressing it changes */
function trackProgress(device: SonosDevice): Preset {
	return {
		name: `${device.Name} Track progress`,
		type: 'simple',
		// The text is set by the feedback, along with the bar behind it
		style: { text: '', size: '18', color: WHITE, bgcolor: BLACK, alignment: 'center:top' },
		feedbacks: [
			{
				feedbackId: FeedbackId.Progress,
				options: { device: device.Uuid, fill: PROGRESS_FILL, track: PROGRESS_TRACK, show_time: true, view: 'cycle' },
			},
		],
		// Pressing it moves on to the next thing to show: the time left, the time played, the length or the percent
		steps: [{ down: [{ actionId: ActionId.ProgressView, options: { device: device.Uuid, mode: 'cycle' } }], up: [] }],
	}
}

function activeStyle(): { bgcolor: number; color: number } {
	return { bgcolor: combineRgb(0, 255, 0), color: BLACK }
}

function itemButton(item: LibTrack, device: SonosDevice, actionId: 'play_favourite' | 'play_radio_station'): Preset {
	const title = item.Title ?? 'Unknown'
	return actionId === 'play_favourite'
		? button(`${title} on ${device.Name}`, title, actionId, { device: device.Uuid, favourite: title })
		: button(`${title} on ${device.Name}`, title, actionId, { device: device.Uuid, station: title })
}

type Presets = [CompanionPresetSection<ModuleTypes>[], CompanionPresetDefinitions<ModuleTypes>]

export function GetPresetsList(ctx: SonosContext): Presets {
	const presets: CompanionPresetDefinitions<ModuleTypes> = {}
	const sections: CompanionPresetSection<ModuleTypes>[] = []

	const shownDevices = selectDevices(ctx.manager, ctx.controlOnly)

	shownDevices.forEach((device) => {
		const id = (name: string): string => `${name}_${device.Uuid}`
		const uuid = device.Uuid
		const name = device.Name

		// Playback
		presets[id('now_playing')] = nowPlaying(device)
		presets[id('progress')] = trackProgress(device)
		presets[id('track_info')] = trackInfo(device)
		presets[id('play_pause')] = button(
			`${name} Play/Pause`,
			// A play and a pause symbol, under the name of the speaker
			`${name}\n${PLAY_SYMBOL} ${PAUSE_SYMBOL}`,
			ActionId.PlayPause,
			{
				device: uuid,
				mode: PlayPauseToggle.Toggle,
			},
			[
				{
					feedbackId: FeedbackId.Playing,
					style: { bgcolor: combineRgb(0, 255, 0), color: BLACK },
					options: { device: uuid },
				},
				{
					feedbackId: FeedbackId.Paused,
					style: { bgcolor: combineRgb(255, 255, 0), color: BLACK },
					options: { device: uuid },
				},
				{
					feedbackId: FeedbackId.Stopped,
					style: { bgcolor: combineRgb(255, 0, 0), color: WHITE },
					options: { device: uuid },
				},
			],
		)
		presets[id('stop')] = button(`${name} Stop`, `${name} Stop`, ActionId.Stop, { device: uuid })
		presets[id('next')] = button(`${name} Next Track`, `${name} Next`, ActionId.NextTrack, { device: uuid })
		presets[id('previous')] = button(`${name} Previous Track`, `${name} Prev`, ActionId.PreviousTrack, {
			device: uuid,
		})
		presets[id('repeat')] = button(
			`${name} Repeat`,
			`${name} Repeat`,
			ActionId.Repeat,
			{ device: uuid, mode: 'cycle' },
			[
				{ feedbackId: FeedbackId.Repeat, style: activeStyle(), options: { device: uuid, mode: 'all' } },
				{
					feedbackId: FeedbackId.Repeat,
					style: { bgcolor: combineRgb(255, 255, 0), color: BLACK },
					options: { device: uuid, mode: 'one' },
				},
			],
		)
		presets[id('shuffle')] = button(
			`${name} Shuffle`,
			`${name} Shuffle`,
			ActionId.Shuffle,
			{ device: uuid, mode: 'toggle' },
			[{ feedbackId: FeedbackId.Shuffle, style: activeStyle(), options: { device: uuid } }],
		)
		presets[id('sleep_30')] = button(`${name} Sleep in 30 minutes`, `${name} Sleep 30m`, ActionId.SleepTimer, {
			device: uuid,
			mode: 'set',
			minutes: 30,
		})

		// Volume
		presets[id('volume_100')] = button(`${name} Volume 100%`, `${name} 100%`, ActionId.Volume, {
			device: uuid,
			volume: 100,
		})
		presets[id('volume_+5')] = VolumeDelta(device, +5)
		presets[id('volume_+1')] = VolumeDelta(device, +1)
		presets[id('volume_-5')] = VolumeDelta(device, -5)
		presets[id('volume_-1')] = VolumeDelta(device, -1)
		presets[id('mute')] = button(`${name} Mute`, `${name} Mute`, ActionId.Mute, { device: uuid, muted: 'toggle' }, [
			{
				feedbackId: FeedbackId.Mute,
				style: { color: WHITE, bgcolor: combineRgb(255, 0, 0) },
				options: { device: uuid },
			},
		])

		// Grouping
		presets[id('party')] = button(`${name} Party mode`, `Party from ${name}`, ActionId.PartyMode, { device: uuid })
		presets[id('ungroup')] = button(`${name} Leave group`, `${name} Leave group`, ActionId.Ungroup, { device: uuid }, [
			{
				feedbackId: FeedbackId.Grouped,
				style: { bgcolor: combineRgb(0, 200, 255), color: BLACK },
				options: { device: uuid },
			},
		])
		presets[id('group_mute')] = button(`${name} Mute group`, `${name} Mute group`, ActionId.GroupMute, {
			device: uuid,
			mode: 'toggle',
		})
		presets[id('group_vol_up')] = button(`${name} Group volume +5%`, `${name} Group +5%`, ActionId.GroupVolumeDelta, {
			device: uuid,
			delta: 5,
		})
		presets[id('group_vol_down')] = button(`${name} Group volume -5%`, `${name} Group -5%`, ActionId.GroupVolumeDelta, {
			device: uuid,
			delta: -5,
		})

		sections.push({
			id: `device_${uuid}`,
			name,
			definitions: [
				{
					id: id('playback'),
					type: 'simple',
					name: 'Playback',
					presets: [
						'now_playing',
						'progress',
						'track_info',
						'play_pause',
						'stop',
						'next',
						'previous',
						'repeat',
						'shuffle',
						'sleep_30',
					].map(id),
				},
				{
					id: id('volume'),
					type: 'simple',
					name: 'Volume',
					presets: ['volume_100', 'volume_+5', 'volume_+1', 'volume_-5', 'volume_-1', 'mute'].map(id),
				},
				{
					id: id('grouping'),
					type: 'simple',
					name: 'Grouping',
					presets: ['party', 'ungroup', 'group_mute', 'group_vol_up', 'group_vol_down'].map(id),
				},
			],
		})
	})

	// Favourites and radio stations are shown for the first speaker, the speaker can be changed after adding the button
	const firstDevice = shownDevices[0]
	if (firstDevice) {
		const favouriteIds: string[] = []
		ctx.favourites.forEach((item, i) => {
			const key = `favourite_${i}`
			presets[key] = itemButton(item, firstDevice, ActionId.PlayFavourite)
			favouriteIds.push(key)
		})
		if (favouriteIds.length) {
			sections.push({
				id: 'favourites',
				name: 'Favourites',
				description: `Plays on ${firstDevice.Name} by default. Change the speaker after adding the button.`,
				definitions: [{ id: 'favourites_group', type: 'simple', name: 'Favourites', presets: favouriteIds }],
			})
		}

		const stationIds: string[] = []
		ctx.radioStations.forEach((item, i) => {
			const key = `station_${i}`
			presets[key] = itemButton(item, firstDevice, ActionId.PlayRadioStation)
			stationIds.push(key)
		})
		if (stationIds.length) {
			sections.push({
				id: 'radio_stations',
				name: 'Radio stations',
				description: `Plays on ${firstDevice.Name} by default. Change the speaker after adding the button.`,
				definitions: [{ id: 'radio_stations_group', type: 'simple', name: 'Radio stations', presets: stationIds }],
			})
		}
	}

	return [sections, presets]
}

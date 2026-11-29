import type { SonosDevice } from '@svrooij/sonos'
import { TRACK_INFO_LABELS, TRACK_INFO_VIEWS, isTrackInfoView, trackInfoText } from './track-info.js'
import { PROGRESS_VIEWS, PROGRESS_VIEW_LABELS, isProgressView, progressText } from './progress-view.js'
import { getGroupMembers } from './device-state.js'
import { encodePng } from './image.js'
import { PROGRESS_FILL, PROGRESS_TRACK, drawProgressBar, rgbFromNumber } from './progress-bar.js'
import type { SonosContext } from './sonos-context.js'
import { DevicePicker, VolumePicker } from './choices.js'
import {
	combineRgb,
	type CompanionOptionValues,
	type CompanionInputFieldDropdown,
	type JsonValue,
} from '@companion-module/base'
import type { AllFeedbackDefs } from './types.js'

// Values of the library's TransportState enum, which is not exported from the package root
const TransportState = {
	Playing: 'PLAYING',
	Transitioning: 'TRANSITIONING',
	Paused: 'PAUSED_PLAYBACK',
	Stopped: 'STOPPED',
} as const

/** The size of the picture of a button, for controls which do not say how big theirs is */
const DEFAULT_PICTURE_SIZE = { width: 72, height: 58 }

export const FeedbackId = {
	Playing: 'playing',
	Paused: 'paused',
	Stopped: 'stopped',
	Volume: 'volume',
	Mute: 'mute',
	Repeat: 'repeat',
	Shuffle: 'shuffle',
	Grouped: 'grouped',
	Coordinator: 'coordinator',
	AlbumArt: 'album_art',
	TrackInfo: 'track_info',
	Progress: 'track_progress',
} as const

export type FeedbackId = (typeof FeedbackId)[keyof typeof FeedbackId]

export enum VolumeComparitor {
	Equal = 'eq',
	LessThan = 'lt',
	GreaterThan = 'gt',
}

function VolumeComparitorPicker(): CompanionInputFieldDropdown<'comparitor'> {
	const options = [
		{ id: VolumeComparitor.Equal, label: 'Equal' },
		{ id: VolumeComparitor.GreaterThan, label: 'Greater than' },
		{ id: VolumeComparitor.LessThan, label: 'Less than' },
	]
	return {
		type: 'dropdown',
		label: 'Comparitor',
		id: 'comparitor',
		default: VolumeComparitor.Equal,
		choices: options,
	}
}

export function GetFeedbacksList(ctx: SonosContext): AllFeedbackDefs {
	// Filled in below
	const feedbacks = {} as AllFeedbackDefs

	const manager = ctx.manager
	const devices = manager.Devices

	const getDevice = (event: { options: CompanionOptionValues }): SonosDevice | undefined =>
		manager.Devices.find((d) => d.Uuid === event.options.device)

	feedbacks[FeedbackId.Playing] = {
		name: 'Device playing',
		type: 'boolean',
		description: 'True if the device is playing',
		options: [DevicePicker(devices)],
		defaultStyle: {
			color: combineRgb(0, 0, 0),
			bgcolor: combineRgb(0, 255, 0),
		},
		callback: (event) => {
			const device = getDevice(event)
			return (
				String(device && ctx.state.transportState(device)) === TransportState.Playing ||
				String(device && ctx.state.transportState(device)) === TransportState.Transitioning
			)
		},
	}
	feedbacks[FeedbackId.Paused] = {
		name: 'Device paused',
		type: 'boolean',
		description: 'True if the device is paused',
		options: [DevicePicker(devices)],
		defaultStyle: {
			color: combineRgb(0, 0, 0),
			bgcolor: combineRgb(255, 255, 0),
		},
		callback: (event) => {
			const device = getDevice(event)
			return String(device && ctx.state.transportState(device)) === TransportState.Paused
		},
	}
	feedbacks[FeedbackId.Stopped] = {
		name: 'Device stopped',
		type: 'boolean',
		description: 'True if the device is stopped',
		options: [DevicePicker(devices)],
		defaultStyle: {
			color: combineRgb(255, 255, 255),
			bgcolor: combineRgb(255, 0, 0),
		},
		callback: (event) => {
			const device = getDevice(event)
			return String(device && ctx.state.transportState(device)) === TransportState.Stopped
		},
	}
	feedbacks[FeedbackId.Mute] = {
		name: 'Device muted',
		type: 'boolean',
		description: 'True if the device is muted',
		options: [DevicePicker(devices)],
		defaultStyle: {
			color: combineRgb(255, 255, 255),
			bgcolor: combineRgb(255, 0, 0),
		},
		callback: (event) => {
			const device = getDevice(event)
			return !!device && !!ctx.state.muted(device)
		},
	}
	feedbacks[FeedbackId.Volume] = {
		name: 'Device volume',
		type: 'boolean',
		description: 'True if the device volume matches',
		options: [DevicePicker(devices), VolumeComparitorPicker(), VolumePicker()],
		defaultStyle: {
			color: combineRgb(255, 255, 255),
			bgcolor: combineRgb(255, 0, 0),
		},
		callback: (event) => {
			const device = getDevice(event)
			const volume = device && ctx.state.volume(device)
			return volume !== undefined && compareVolume(event.options.volume, event.options.comparitor, volume)
		},
	}

	feedbacks[FeedbackId.Repeat] = {
		name: 'Device repeat mode',
		type: 'boolean',
		description: 'True if the device has the chosen repeat mode',
		options: [
			DevicePicker(devices),
			{
				type: 'dropdown',
				label: 'Repeat mode',
				id: 'mode',
				default: 'all',
				choices: [
					{ id: 'off', label: 'Off' },
					{ id: 'all', label: 'Repeat all' },
					{ id: 'one', label: 'Repeat one' },
				],
			},
		],
		defaultStyle: {
			color: combineRgb(0, 0, 0),
			bgcolor: combineRgb(0, 255, 0),
		},
		callback: (event) => {
			const device = getDevice(event)
			return !!device && ctx.state.playMode(device)?.repeat === event.options.mode
		},
	}
	feedbacks[FeedbackId.Shuffle] = {
		name: 'Device shuffle',
		type: 'boolean',
		description: 'True if shuffle is on',
		options: [DevicePicker(devices)],
		defaultStyle: {
			color: combineRgb(0, 0, 0),
			bgcolor: combineRgb(0, 255, 0),
		},
		callback: (event) => {
			const device = getDevice(event)
			return !!device && !!ctx.state.playMode(device)?.shuffle
		},
	}
	feedbacks[FeedbackId.Grouped] = {
		name: 'Device grouped',
		type: 'boolean',
		description: 'True if the device is grouped with other speakers',
		options: [DevicePicker(devices)],
		defaultStyle: {
			color: combineRgb(0, 0, 0),
			bgcolor: combineRgb(0, 200, 255),
		},
		callback: (event) => {
			const device = getDevice(event)
			return !!device && getGroupMembers(manager, device).length > 1
		},
	}
	feedbacks[FeedbackId.Coordinator] = {
		name: 'Device is group coordinator',
		type: 'boolean',
		description: 'True if the device is the coordinator of its group (the one which is playing)',
		options: [DevicePicker(devices)],
		defaultStyle: {
			color: combineRgb(0, 0, 0),
			bgcolor: combineRgb(255, 165, 0),
		},
		callback: (event) => {
			return !!getDevice(event)?.IsCoordinator
		},
	}
	feedbacks[FeedbackId.AlbumArt] = {
		name: 'Device album art',
		type: 'advanced',
		description:
			'Shows the album art of what the speaker is playing as the picture on the button. Text on the button is drawn over it.',
		options: [
			DevicePicker(devices),
			{
				type: 'checkbox',
				id: 'dim',
				label: 'Dim the art while paused or stopped',
				description: 'Makes the text of the button easier to read over the art when nothing is playing',
				default: true,
			},
			{
				type: 'checkbox',
				id: 'name_without_art',
				label: 'Show the speaker name when there is no art',
				description: 'Sets the text of the button to the name of the speaker, so it is not blank',
				default: false,
			},
		],
		// The picture, and the text only when there is no art to show and the speaker name was asked for
		affectedProperties: ['png64', 'pngalignment', 'text'],
		callback: async (event) => {
			const device = getDevice(event)
			if (!device) return {}

			// Controls which cannot show a buffer do not say how big a picture should be, and use the usual size
			const size = event.image ?? DEFAULT_PICTURE_SIZE
			const transport = ctx.state.transportState(device)
			const dimmed =
				event.options.dim !== false && (transport === TransportState.Paused || transport === TransportState.Stopped)

			const png = await ctx.art.getPng(ctx.state.track(device)?.AlbumArtUri, size.width, size.height, dimmed)
			if (png) return { png64: png, pngalignment: 'center:center' }
			return event.options.name_without_art === true ? { text: device.Name } : {}
		},
	}

	feedbacks[FeedbackId.TrackInfo] = {
		name: 'Track information',
		type: 'advanced',
		description:
			'Sets the text of the button to the track, album or artist of what the speaker is playing. Shows the name of the speaker when there is nothing to show.',
		options: [
			DevicePicker(devices),
			{
				type: 'dropdown',
				id: 'show',
				label: 'Show',
				default: 'track_album',
				choices: TRACK_INFO_VIEWS.map((view) => ({ id: view, label: TRACK_INFO_LABELS[view] })),
			},
		],
		affectedProperties: ['text'],
		callback: (event) => {
			const device = getDevice(event)
			if (!device) return {}

			// Buttons made before there was a choice have none, and show the track and album
			const view = isTrackInfoView(event.options.show) ? event.options.show : 'track_album'
			return { text: trackInfoText(view, ctx.state.track(device), device.Name) }
		},
	}
	feedbacks[FeedbackId.Progress] = {
		name: 'Track progress bar',
		type: 'advanced',
		description:
			'Draws a bar as the picture of the button, filling as the track plays, and can show the time left, the time played, the length or the percent as its text. Empty for a track with no length, such as a radio stream.',
		options: [
			DevicePicker(devices),
			{ type: 'colorpicker', id: 'fill', label: 'Bar colour', default: PROGRESS_FILL },
			{ type: 'colorpicker', id: 'track', label: 'Colour of the rest of the bar', default: PROGRESS_TRACK },
			{
				type: 'dropdown',
				id: 'view',
				label: 'What the text shows',
				description:
					'Follow the choice made by pressing the button (see the Track time display action), or always show one thing',
				default: 'cycle',
				choices: [
					{ id: 'cycle', label: 'As chosen with the button' },
					...PROGRESS_VIEWS.map((view) => ({ id: view, label: PROGRESS_VIEW_LABELS[view] })),
				],
			},
			{
				type: 'checkbox',
				id: 'show_time',
				label: 'Show the time left as the button text',
				default: true,
			},
		],
		affectedProperties: ['png64', 'pngalignment', 'text'],
		callback: async (event) => {
			const device = getDevice(event)
			if (!device) return {}

			const size = event.image ?? DEFAULT_PICTURE_SIZE
			const colors = {
				fill: rgbFromNumber(typeof event.options.fill === 'number' ? event.options.fill : PROGRESS_FILL),
				track: rgbFromNumber(typeof event.options.track === 'number' ? event.options.track : PROGRESS_TRACK),
				background: { r: 0, g: 0, b: 0 },
			}
			const progress = ctx.state.progress(device)
			const pixels = drawProgressBar(size.width, size.height, progress?.fraction ?? 0, colors)
			const picture = {
				png64: encodePng(pixels, size.width, size.height).toString('base64'),
				pngalignment: 'center:center' as const,
			}

			if (event.options.show_time === false) return picture
			// Buttons made before there was a choice have none, and follow the button
			const view = isProgressView(event.options.view) ? event.options.view : ctx.progressView.get(device.Uuid)
			return { ...picture, text: progressText(view, progress) }
		},
	}

	return feedbacks
}

function compareVolume(
	target: JsonValue | undefined,
	comparitor: JsonValue | undefined,
	currentValue: number,
): boolean {
	const targetVolume = Number(target)
	if (isNaN(targetVolume)) {
		return false
	}

	switch (comparitor) {
		case VolumeComparitor.GreaterThan:
			return currentValue > targetVolume
		case VolumeComparitor.LessThan:
			return currentValue < targetVolume
		default:
			return currentValue === targetVolume
	}
}

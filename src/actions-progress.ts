import { ActionId } from './action-ids.js'
import { getDevice } from './action-utils.js'
import { DevicePicker } from './choices.js'
import { PROGRESS_VIEWS, PROGRESS_VIEW_LABELS, isProgressView } from './progress-view.js'
import type { SonosContext } from './sonos-context.js'
import type { ActionDefs } from './types.js'

export function GetProgressActions(ctx: SonosContext): ActionDefs<'progress_view'> {
	return {
		[ActionId.ProgressView]: {
			name: 'Track time display',
			description:
				'Choose what the track progress buttons of a speaker show: the time left, the time played, the length of the track or the percent played. Cycling moves on to the next one. It applies to every progress button of the speaker which follows the choice.',
			options: [
				DevicePicker(ctx.manager.Devices),
				{
					type: 'dropdown',
					label: 'Show',
					id: 'mode',
					default: 'cycle',
					choices: [
						{ id: 'cycle', label: 'Next one (cycle through them)' },
						...PROGRESS_VIEWS.map((view) => ({ id: view, label: PROGRESS_VIEW_LABELS[view] })),
					],
				},
			],
			callback: async (action) => {
				const device = getDevice(ctx, action)
				if (!device) return

				// Buttons made before there was a choice have none, and cycle
				const mode = action.options.mode ?? 'cycle'
				if (mode === 'cycle') ctx.progressView.cycle(device.Uuid)
				else if (isProgressView(mode)) ctx.progressView.set(device.Uuid, mode)
				else throw new Error("Invalid option 'mode'")

				ctx.redrawProgress()
			},
		},
	}
}

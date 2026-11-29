import { CreateConvertToBooleanFeedbackUpgradeScript, type CompanionStaticUpgradeScript } from '@companion-module/base'
import { CONTROL_ALL, DEFAULT_POLL_INTERVAL, LISTENER_AUTO, type DeviceConfig } from './config.js'

const AddDefaultSettings: CompanionStaticUpgradeScript<DeviceConfig> = (_context, props) => ({
	updatedConfig: props.config && {
		...props.config,
		pollInterval: props.config.pollInterval ?? DEFAULT_POLL_INTERVAL,
		listenerHost: props.config.listenerHost ?? LISTENER_AUTO,
	},
	updatedActions: [],
	updatedFeedbacks: [],
})

// Fill in the "create presets and variables for" setting added in v2.1.0.
// Companion runs each script once, in order, so this has to be a new script rather than a change to the one above.
const AddControlOnlySetting: CompanionStaticUpgradeScript<DeviceConfig> = (_context, props) => ({
	updatedConfig: props.config && {
		...props.config,
		controlOnly: props.config.controlOnly ?? CONTROL_ALL,
	},
	updatedActions: [],
	updatedFeedbacks: [],
})

export const UpgradeScripts: CompanionStaticUpgradeScript<DeviceConfig>[] = [
	CreateConvertToBooleanFeedbackUpgradeScript({
		playing: true,
		paused: true,
		stopped: true,
		volume: true,
	}),
	// Fill in the settings added in v2.0.0 for existing connections.
	// Without values the settings form is invalid, which stops it from being saved.
	AddDefaultSettings,
	AddControlOnlySetting,
]

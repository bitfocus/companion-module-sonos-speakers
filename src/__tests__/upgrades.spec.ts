import { describe, expect, it } from 'vitest'
import { CONTROL_ALL, DEFAULT_POLL_INTERVAL, LISTENER_AUTO, type DeviceConfig } from '../config.js'
import { UpgradeScripts } from '../upgrades.js'

/** Run every upgrade script on a saved config, in order, like Companion does for an old connection */
function upgrade(config: DeviceConfig | null): DeviceConfig | null {
	return UpgradeScripts.reduce<DeviceConfig | null>((current, script) => {
		const result = script({} as never, { config: current, secrets: undefined, actions: [], feedbacks: [] })
		// A script which returns no config leaves it unchanged
		return result.updatedConfig ?? current
	}, config)
}

describe('upgrade scripts', () => {
	it('fill in every setting which was added after the connection was saved', () => {
		expect(upgrade({ bonjour_host: '192.168.1.5:1443' })).toEqual({
			bonjour_host: '192.168.1.5:1443',
			pollInterval: DEFAULT_POLL_INTERVAL,
			listenerHost: LISTENER_AUTO,
			controlOnly: CONTROL_ALL,
		})
	})

	it('keep the settings the user has already chosen', () => {
		const config = { host: '10.0.0.9', pollInterval: 0, listenerHost: '10.0.0.2', controlOnly: 'RINCON_A' }
		expect(upgrade(config)).toEqual(config)
	})

	it('leave a connection without a config alone', () => {
		expect(upgrade(null)).toBeNull()
	})

	it('can be run again without changing the result', () => {
		const once = upgrade({ host: '10.0.0.9' })
		expect(upgrade(once)).toEqual(once)
	})
})

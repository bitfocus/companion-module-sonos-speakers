import { describe, expect, it } from 'vitest'
import { DevicePicker, FadePicker, MutedPicker, VolumePicker } from '../choices.js'
import { asDevice, fakeDevice } from './helpers.js'

describe('DevicePicker', () => {
	const devices = [asDevice(fakeDevice('A', 'Kitchen')), asDevice(fakeDevice('B', 'Office'))]

	it('lists the speakers by name, with the first selected', () => {
		const picker = DevicePicker(devices)
		expect(picker.choices).toEqual([
			{ id: 'A', label: 'Kitchen' },
			{ id: 'B', label: 'Office' },
		])
		expect(picker.default).toBe('A')
		expect(picker.id).toBe('device')
	})

	it('can use another id and label for a second speaker choice', () => {
		const picker = DevicePicker(devices, 'target', 'Join the group of')
		expect(picker).toMatchObject({ id: 'target', label: 'Join the group of' })
	})

	it('has no default when there are no speakers', () => {
		expect(DevicePicker([]).default).toBe('')
	})
})

describe('number pickers', () => {
	it('keeps the volume between 0 and 100', () => {
		expect(VolumePicker()).toMatchObject({ id: 'volume', min: 0, max: 100 })
	})

	it('has a fade time which starts at 0 so existing behaviour is unchanged', () => {
		expect(FadePicker()).toMatchObject({ id: 'fade', default: 0, min: 0 })
	})
})

describe('MutedPicker', () => {
	it('offers toggle, mute and unmute, toggling by default', () => {
		expect(MutedPicker.default).toBe('toggle')
		expect(MutedPicker.choices.map((c) => c.id)).toEqual(['toggle', 'mute', 'unmute'])
	})
})

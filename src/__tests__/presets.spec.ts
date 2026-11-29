import { describe, expect, it } from 'vitest'
import { GetPresetsList } from '../presets.js'
import { fakeContext, fakeDevice } from './helpers.js'

const kitchen = fakeDevice('A', 'Kitchen')
const office = fakeDevice('B', 'Office')

describe('GetPresetsList', () => {
	it('creates presets and a section for every speaker by default', () => {
		const [sections, presets] = GetPresetsList(fakeContext([kitchen, office]))

		expect(sections.map((s) => s.id)).toEqual(['device_A', 'device_B'])
		expect(presets).toHaveProperty('play_pause_A')
		expect(presets).toHaveProperty('play_pause_B')
	})

	it('creates presets only for the chosen speaker', () => {
		const [sections, presets] = GetPresetsList(fakeContext([kitchen, office], { controlOnly: 'B' }))

		expect(sections.map((s) => s.id)).toEqual(['device_B'])
		expect(presets).toHaveProperty('play_pause_B')
		expect(Object.keys(presets).filter((key) => key.endsWith('_A'))).toEqual([])
	})

	it('creates nothing when the chosen speaker does not exist', () => {
		const [sections, presets] = GetPresetsList(fakeContext([kitchen, office], { controlOnly: 'Z' }))
		expect(sections).toEqual([])
		expect(presets).toEqual({})
	})

	it('creates nothing when there are no speakers', () => {
		expect(GetPresetsList(fakeContext([]))).toEqual([[], {}])
	})

	it('ties every preset button to its own speaker', () => {
		const [, presets] = GetPresetsList(fakeContext([kitchen, office]))
		const press = presets['volume_+5_B']
		if (press?.type !== 'simple') throw new Error('expected a simple preset')

		expect(press.steps[0].down[0].options).toMatchObject({ device: 'B', delta: 5 })
	})

	describe('favourites and radio stations', () => {
		const favourites = [{ Title: 'Morning' }, { Title: 'Evening' }]

		it('play on the first speaker by default', () => {
			const [sections, presets] = GetPresetsList(fakeContext([kitchen, office], { favourites }))
			const favourite = presets['favourite_0']
			if (favourite?.type !== 'simple') throw new Error('expected a simple preset')

			expect(sections.map((s) => s.id)).toContain('favourites')
			expect(favourite.steps[0].down[0].options).toMatchObject({ device: 'A', favourite: 'Morning' })
		})

		it('play on the chosen speaker when only one is shown', () => {
			const [, presets] = GetPresetsList(fakeContext([kitchen, office], { favourites, controlOnly: 'B' }))
			const favourite = presets['favourite_1']
			if (favourite?.type !== 'simple') throw new Error('expected a simple preset')

			expect(favourite.steps[0].down[0].options).toMatchObject({ device: 'B', favourite: 'Evening' })
		})

		it('are left out when there are none', () => {
			const [sections] = GetPresetsList(fakeContext([kitchen]))
			expect(sections.map((s) => s.id)).not.toContain('favourites')
			expect(sections.map((s) => s.id)).not.toContain('radio_stations')
		})

		it('include radio stations', () => {
			const [sections, presets] = GetPresetsList(fakeContext([kitchen], { radioStations: [{ Title: 'Jazz FM' }] }))
			expect(sections.map((s) => s.id)).toContain('radio_stations')
			expect(presets).toHaveProperty('station_0')
		})
	})
})

describe('now playing button', () => {
	const nowPlaying = (controlOnly?: string) => {
		const [sections, presets] = GetPresetsList(fakeContext([kitchen, office], { controlOnly }))
		return { sections, presets }
	}

	it('toggles playback of its own speaker', () => {
		const preset = nowPlaying().presets['now_playing_B']
		if (preset?.type !== 'simple') throw new Error('expected a simple preset')

		expect(preset.steps[0].down[0]).toMatchObject({ actionId: 'play_pause', options: { device: 'B', mode: 'toggle' } })
	})

	it('shows the album art of its own speaker, and names the speaker', () => {
		const preset = nowPlaying().presets['now_playing_B']
		if (preset?.type !== 'simple') throw new Error('expected a simple preset')

		expect(preset.feedbacks[0]).toMatchObject({ feedbackId: 'album_art', options: { device: 'B' } })
		expect(preset.style.text).toBe('Office')
	})

	it('shows when playback is paused or stopped, without covering the art', () => {
		const preset = nowPlaying().presets['now_playing_B']
		if (preset?.type !== 'simple') throw new Error('expected a simple preset')

		const overlays = preset.feedbacks.filter((f) => f.feedbackId === 'paused' || f.feedbackId === 'stopped')
		expect(overlays.map((f) => f.feedbackId)).toEqual(['paused', 'stopped'])
		// The state goes on a second line, using a real line break rather than the characters backslash and n
		expect(overlays.map((f) => (f.style as { text: string }).text)).toEqual(['Office\nPAUSED', 'Office\nSTOPPED'])
		for (const overlay of overlays) {
			expect(overlay.style).toHaveProperty('text')
			expect(overlay.style).not.toHaveProperty('bgcolor')
		}
	})

	it('is in the playback section of its speaker', () => {
		const { sections } = nowPlaying()
		const playback = sections.find((s) => s.id === 'device_B')?.definitions.find((d) => d.id === 'playback_B')
		expect(playback && 'presets' in playback ? playback.presets : []).toContain('now_playing_B')
	})

	it('is only made for the chosen speaker when the module is set to one', () => {
		const { presets } = nowPlaying('A')
		expect(presets).toHaveProperty('now_playing_A')
		expect(presets).not.toHaveProperty('now_playing_B')
	})
})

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

	it('shows the album art of its own speaker, with no text over it while it is playing', () => {
		const preset = nowPlaying().presets['now_playing_B']
		if (preset?.type !== 'simple') throw new Error('expected a simple preset')

		expect(preset.feedbacks[0]).toMatchObject({
			feedbackId: 'album_art',
			options: { device: 'B', dim: true, name_without_art: true },
		})
		expect(preset.style.text).toBe('')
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

describe('track progress button', () => {
	const progress = (controlOnly?: string) => {
		const [sections, presets] = GetPresetsList(fakeContext([kitchen, office], { controlOnly }))
		return { sections, presets }
	}

	it('shows the progress of its own speaker, with the time left as its text', () => {
		const preset = progress().presets['progress_B']
		if (preset?.type !== 'simple') throw new Error('expected a simple preset')

		expect(preset.feedbacks).toHaveLength(1)
		expect(preset.feedbacks[0]).toMatchObject({
			feedbackId: 'track_progress',
			options: { device: 'B', show_time: true },
		})
		// The feedback sets the text, so there is none of its own to get in the way
		expect(preset.style.text).toBe('')
	})

	it('cycles what its speaker shows when it is pressed', () => {
		const preset = progress().presets['progress_B']
		if (preset?.type !== 'simple') throw new Error('expected a simple preset')

		expect(preset.steps[0].down).toHaveLength(1)
		expect(preset.steps[0].down[0]).toMatchObject({
			actionId: 'progress_view',
			options: { device: 'B', mode: 'cycle' },
		})
	})

	it('shows what the cycle has reached', () => {
		const preset = progress().presets['progress_B']
		if (preset?.type !== 'simple') throw new Error('expected a simple preset')
		expect(preset.feedbacks[0]).toMatchObject({ options: { view: 'cycle' } })
	})

	it('is in the playback section of its speaker', () => {
		const playback = progress()
			.sections.find((s) => s.id === 'device_B')
			?.definitions.find((d) => d.id === 'playback_B')
		expect(playback && 'presets' in playback ? playback.presets : []).toContain('progress_B')
	})

	it('is only made for the chosen speaker when the module is set to one', () => {
		const { presets } = progress('A')
		expect(presets).toHaveProperty('progress_A')
		expect(presets).not.toHaveProperty('progress_B')
	})
})

describe('play/pause button', () => {
	const playPause = () => {
		const preset = GetPresetsList(fakeContext([kitchen, office]))[1]['play_pause_B']
		if (preset?.type !== 'simple') throw new Error('expected a simple preset')
		return preset
	}

	it('shows a play and a pause symbol under the name of the speaker, instead of letters', () => {
		expect(playPause().style.text).toBe('Office\n▶ ❚❚')
		expect(playPause().style.text).not.toContain('P/P')
	})

	it('still toggles playback of its own speaker, and shows the state', () => {
		expect(playPause().steps[0].down[0]).toMatchObject({
			actionId: 'play_pause',
			options: { device: 'B', mode: 'toggle' },
		})
		expect(playPause().feedbacks.map((f) => f.feedbackId)).toEqual(['playing', 'paused', 'stopped'])
	})
})

describe('track information button', () => {
	const trackInfo = (controlOnly?: string) => {
		const [sections, presets] = GetPresetsList(fakeContext([kitchen, office], { controlOnly }))
		return { sections, presets }
	}

	it('shows the track and album of its own speaker', () => {
		const preset = trackInfo().presets['track_info_B']
		if (preset?.type !== 'simple') throw new Error('expected a simple preset')

		expect(preset.feedbacks).toHaveLength(1)
		expect(preset.feedbacks[0]).toMatchObject({
			feedbackId: 'track_info',
			options: { device: 'B', show: 'track_album' },
		})
		// The feedback sets the text
		expect(preset.style.text).toBe('')
	})

	it('is only for looking at', () => {
		const preset = trackInfo().presets['track_info_B']
		if (preset?.type !== 'simple') throw new Error('expected a simple preset')
		expect(preset.steps[0].down).toEqual([])
	})

	it('is in the playback section of its speaker', () => {
		const playback = trackInfo()
			.sections.find((s) => s.id === 'device_B')
			?.definitions.find((d) => d.id === 'playback_B')
		expect(playback && 'presets' in playback ? playback.presets : []).toContain('track_info_B')
	})

	it('is only made for the chosen speaker when the module is set to one', () => {
		const { presets } = trackInfo('A')
		expect(presets).toHaveProperty('track_info_A')
		expect(presets).not.toHaveProperty('track_info_B')
	})
})

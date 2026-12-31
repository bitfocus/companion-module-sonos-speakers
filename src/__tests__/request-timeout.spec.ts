import { createServer, request, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SonosDevice, SonosManager } from '@svrooij/sonos'
import { LimitSonosRequests } from '../request-timeout.js'

// These use the real Sonos library against a small server on this computer, as the point is what happens to the
// connections the library makes
const channel = { InstanceID: 0, Channel: 'Master' }
const volumeReply =
	'<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>' +
	'<u:GetVolumeResponse xmlns:u="urn:schemas-upnp-org:service:RenderingControl:1"><CurrentVolume>12</CurrentVolume>' +
	'</u:GetVolumeResponse></s:Body></s:Envelope>'

let server: Server
let port: number
/** The connections which are open to the pretend speaker */
const open = new Set<Socket>()
/** How the pretend speaker answers. By default it takes the request and never says anything. */
let answer: (response: ServerResponse) => void
let stopLimiting: () => void

beforeEach(async () => {
	answer = () => {}
	server = createServer((_request, response) => answer(response))
	server.on('connection', (socket) => {
		open.add(socket)
		socket.on('close', () => open.delete(socket))
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	port = (server.address() as AddressInfo).port
	stopLimiting = LimitSonosRequests({ read: 200, command: 800 })
})

afterEach(async () => {
	stopLimiting()
	server.closeAllConnections()
	await new Promise((resolve) => server.close(resolve))
})

const speaker = (): SonosDevice => new SonosDevice('127.0.0.1', port)

describe('a speaker which accepts connections and never answers', () => {
	it('has each request for its status cancelled, leaving no connection open', async () => {
		const device = speaker()
		const requests = Array.from({ length: 8 }, async () => device.RenderingControlService.GetVolume(channel))

		const results = await Promise.allSettled(requests)

		expect(results.map((r) => r.status)).toEqual(Array(8).fill('rejected'))
		await expect.poll(() => open.size).toBe(0)
	})

	it('gives a command longer than a reading, as some take a while', async () => {
		const started = Date.now()
		await expect(speaker().Play()).rejects.toThrow()
		expect(Date.now() - started).toBeGreaterThanOrEqual(700)
		await expect.poll(() => open.size).toBe(0)
	})

	it('cannot keep connecting waiting', async () => {
		await expect(new SonosManager().InitializeFromDevice('127.0.0.1', port)).rejects.toThrow()
		await expect.poll(() => open.size).toBe(0)
	})
})

describe('a speaker which drops attempts to connect', () => {
	it('is not waited for longer than one which never answers', async () => {
		// A name which is never looked up leaves the connection pending, as dropped packets would
		const pending = request({
			host: 'speaker.invalid',
			headers: { SOAPAction: '"urn:schemas-upnp-org:service:RenderingControl:1#GetVolume"' },
			lookup: () => {},
		})
		const failed = new Promise<Error>((resolve) => pending.on('error', resolve))
		pending.end('body')

		await expect(failed).resolves.toMatchObject({ message: expect.stringContaining('No answer from the speaker') })
	}, 2000)
})

describe('a speaker which answers', () => {
	it('is not affected, also when a connection is used again', async () => {
		answer = (response) => response.end(volumeReply)
		const device = speaker()

		for (let reading = 0; reading < 3; reading++) {
			await expect(device.RenderingControlService.GetVolume(channel)).resolves.toMatchObject({ CurrentVolume: 12 })
		}
	})
})

describe('other requests', () => {
	it('are left alone', async () => {
		answer = (response) => void setTimeout(() => response.end('late'), 500)

		const response = await fetch(`http://127.0.0.1:${port}/art.png`)
		await expect(response.text()).resolves.toBe('late')
	})
})

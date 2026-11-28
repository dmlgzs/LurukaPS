import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import images from '../configs/gacha-artwork.json' with { type: 'json' }
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { GachaArtwork } from '../src/gacha-artwork.js'
import { GachaCatalog } from '../src/gacha.js'
import { GachaDrawEngine } from '../src/gacha-draw.js'
import { gachaTables } from '../src/gacha-tables.js'
import { gachaPoolDetail } from '../src/gacha-detail.js'
import { ErrorCode } from '../src/error-codes.js'

test('current1.0 UP detail URLs serve every verified current portrait without a listener, account or draw', () => {
    const t = gachaTables(new Tables(configuration().tables)),
        catalog = new GachaCatalog(t),
        engine = new GachaDrawEngine(catalog, t),
        art = new GachaArtwork(),
        urls = art.urls('http://current-artwork.test:20001/'),
        hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
    assert.equal(images.source.client_version, '1.0.0')
    assert.equal(images.source.table_version, '3217420')
    assert.equal(images.source.asset_version, '3217420')
    assert.equal(images.source.manifest_sha256, 'ce7bb0118ed6c1e0d71d0728f7fd0236d156a0f6a497908bc2b7fe5af02ba361')
    for (const name of ['hero_clothing', 'soulessence', 'gacha_pool'])
        assert.equal(images.source.table_hashes[name], hash(fs.readFileSync(path.join(t.dir, name + '.json'))))
    engine.draw = () => assert.fail('portrait details must not draw or create account state')
    const needed = new Set()
    for (const pool of [1001, 2001]) {
        const detail = gachaPoolDetail(catalog, engine, t, pool, urls)
        assert.equal(detail.probability_up_target.hidden, false)
        for (const row of [detail.probability_up_target.star5, detail.probability_up_target.star4].flatMap(
            (r) => r.objects,
        )) {
            const url = new URL(row.cdnImage)
            assert.equal(url.origin, 'http://current-artwork.test:20001')
            assert.match(url.pathname, /^\/assets\/gacha\/[a-f0-9]{64}\.png$/)
            needed.add(url.pathname)
            const response = {
                writeHead(status, headers) {
                    this.status = status
                    this.headers = headers
                },
                end(bytes) {
                    this.bytes = bytes
                },
            }
            assert.equal(art.respond({ method: 'GET', headers: {} }, response, url.pathname), true)
            assert.equal(response.status, 200)
            assert.equal(response.headers['content-type'], 'image/png')
            const source = images.images.find((r) => url.pathname.includes(r.sha256))
            assert(source, 'detail image must resolve to a verified current asset')
            assert.equal(hash(response.bytes), source.sha256)
            assert.equal(response.bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
            assert.equal(response.bytes.readUInt32BE(16), source.width)
            assert.equal(response.bytes.readUInt32BE(20), source.height)
            assert.equal(source.width, 432)
            assert.equal(source.height, 840)
            assert.match(source.bundle.name, /^default_package\/bundle\d+$/)
        }
    }
    assert.equal(needed.size, 7)
    assert.equal(art.images.size, needed.size)
    const old = structuredClone(images)
    old.source.table_version = '2451868'
    old.source.asset_version = '2302423'
    assert.equal(new GachaArtwork(old).images.size, art.images.size, 'source version labels cannot block valid images')
    old.images[0].sha256 = '0'.repeat(64)
    assert.throws(
        () => new GachaArtwork(old),
        (e) => e.code === ErrorCode.GameConfig,
        'PNG integrity remains mandatory',
    )
})

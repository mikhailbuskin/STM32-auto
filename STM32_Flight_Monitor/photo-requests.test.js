const assert = require('node:assert/strict');
const {test} = require('node:test');
const PhotoRequests = require('./public/photo-requests');

function setup(receive = async () => true) {
    const sent = [];
    let clock = 1700000000000;
    const jobs = new PhotoRequests({
        now: () => clock, radioError: () => '', receive, send: id => sent.push(id)
    });
    function advance(ms) { clock += ms; jobs.tick(); }
    return {jobs, sent, advance};
}

test('lost packets have a bounded retry budget and manual retry preserves the ID', () => {
    const {jobs, sent, advance} = setup();
    const id = jobs.take(0);
    for (let i = 0; i < 4; i++) { advance(2600); advance(300); }
    advance(60000);
    assert.deepEqual(sent, [id,id,id,id]);
    assert.equal(jobs.current.failed, true);
    assert.equal(jobs.current.error, 'No Pixel reply');
    jobs.retry(jobs.current);
    assert.equal(sent[4], id);
    assert.equal(jobs.current.failed, false);
});

test('a failed request does not block new photos or confuse late delivery', async () => {
    const {jobs, sent, advance} = setup();
    const id = jobs.take(0);
    for (let i = 0; i < 4; i++) {
        jobs.capture({id, failed:true, status:'Camera busy or unavailable'});
        advance(3500);
    }
    assert.ok(jobs.current.failed);
    const next = jobs.take(0);
    assert.ok(next > id);
    assert.equal(sent.at(-1), next);
    jobs.capture({id:next, status:'Taking photo…'});
    jobs.available(id);
    await Promise.resolve();
    assert.equal(jobs.jobs.has(id),false);
    assert.equal(jobs.current.id,next);
    assert.equal(jobs.current.stage,'capture');
    jobs.capture({id:next, status:'Saved on Pixel · uploading'});
    assert.equal(jobs.current.stage,'upload');
    jobs.available(next);
    await Promise.resolve();
    assert.equal(jobs.current.stage,'done');
});

test('upload and download retries never re-fire the shutter', async () => {
    let count = 0;
    const {jobs, sent, advance} = setup(async () => {
        if (++count === 1) return false;
        if (count <= 4) throw Error('network');
        return true;
    });
    const retries = [];
    jobs.retryUpload = id => retries.push(id);
    const id = jobs.take(0);
    jobs.capture({id,stage:'upload',failed:true,status:'Upload failed'});
    for (let i = 0; i < 4; i++) { advance(10000); await Promise.resolve(); }
    assert.equal(jobs.current.failed,true);
    assert.equal(count,4);
    jobs.retry(jobs.current);
    assert.deepEqual(retries,[id]);
    await Promise.resolve();
    assert.equal(jobs.current.stage,'done');
    assert.deepEqual(sent,[id]);
});

test('a new server notice supersedes an in-flight upload check', async () => {
    let finish;
    const {jobs, sent, advance} = setup(() => new Promise(resolve => { finish = resolve; }));
    const id = jobs.take(0);
    jobs.capture({id,stage:'upload'});
    advance(10000);
    jobs.available(id);
    finish(false);
    await Promise.resolve();
    advance(300);
    finish(true);
    await Promise.resolve();
    assert.equal(jobs.current.stage,'done');
    assert.deepEqual(sent,[id]);
});

test('receiver loss blocks transmissions and shows the reason', () => {
    const {jobs, sent, advance} = setup();
    const id = jobs.take(0);
    jobs.radioError = () => 'RC signal lost';
    advance(2600);
    advance(300);
    assert.deepEqual(sent,[id]);
    assert.equal(jobs.current.error,'RC signal lost');
    jobs.radioError = () => '';
    advance(3500);
    assert.deepEqual(sent,[id,id]);
});

// The Pixel deduplicates PH by ID. Never create a new ID on a retry, and
// once a save is confirmed only retry delivery, never the shutter.
class PhotoRequests {
    constructor({send, receive, radioError, retryUpload = () => {}, now = Date.now}) {
        this.send = send;
        this.retryUpload = retryUpload;
        this.receive = receive;
        this.radioError = radioError;
        this.now = now;
        this.jobs = new Map();
        this.lastId = 0;
        this.nextSend = 0;
    }

    take(lastPhoto) {
        const id = this.lastId = Math.max(Math.floor(this.now() / 1000), this.lastId + 1, lastPhoto + 1);
        const job = {id, stage:'send', attempts:0, due:this.now()};
        this.jobs.set(id, job);
        this.current = job;
        this.tick();
        return id;
    }

    retry(job) {
        if (!job.failed) return;
        this.current = job;
        job.failed = false;
        job.attempts = 0;
        job.error = '';
        job.due = this.now();
        if (job.stage === 'upload') this.retryUpload(job.id);
        this.tick();
    }

    fail(job, reason) {
        job.error = reason;
        job.failed = job.attempts >= 4;
        job.due = this.now() + (job.stage === 'send' ? 3200 : 4000);
    }

    tick() {
        const now = this.now();
        for (const job of this.jobs.values()) {
            if (job.failed || job.busy || now < job.due) continue;
            if (job.stage === 'send') {
                if (now < this.nextSend) continue;
                job.attempts++;
                const problem = this.radioError();
                if (problem) {
                    this.fail(job, problem);
                    continue;
                }
                // Space concurrent retries so they can't flood the serial bridge.
                this.nextSend = now + 400;
                job.stage = 'reply';
                job.due = now + 2500;
                try { this.send(job.id); }
                catch { job.stage = 'send'; this.fail(job, 'Radio unavailable'); }
            } else if (job.stage === 'reply' || job.stage === 'capture') {
                const reason = job.stage === 'reply' ? 'No Pixel reply' : 'Capture unconfirmed';
                job.stage = 'send';
                this.fail(job, this.radioError() || reason);
                job.due = now;
            } else {
                this.fetchPhoto(job);
            }
        }
    }

    capture(message) {
        const job = this.jobs.get(message.id);
        if (!job || job.stage === 'download') return;
        // Accept existing gateways that predate the structured stage field.
        const stage = message.stage || (message.status.startsWith('Saved') ? 'upload' : 'capture');
        if (stage === 'download') return this.available(job.id);
        if (stage === 'upload') {
            if (job.stage !== 'upload') {
                Object.assign(job, {stage, attempts:0, failed:false, error:'', due:this.now()+10000});
            }
            if (message.failed && !job.failed) {
                job.error = 'Upload failed';
                job.due = Math.min(job.due, this.now() + 3000);
            }
        } else if (job.stage !== 'upload' && !job.failed) {
            if (message.failed) {
                job.stage = 'send';
                this.fail(job, message.status);
            } else {
                job.stage = 'capture';
                job.error = '';
                job.due = this.now() + 10000;
            }
        }
    }

    available(id) {
        const job = this.jobs.get(id);
        if (!job) return false;
        if (job.stage !== 'download') {
            Object.assign(job, {stage:'download', due:this.now(), failed:false, error:'', attempts:0});
            if (!job.busy) this.fetchPhoto(job);
        }
        return true;
    }

    async fetchPhoto(job) {
        const stage = job.stage;
        job.busy = true;
        job.attempts++;
        try {
            const found = await this.receive(job.id);
            if (found) this.complete(job.id);
            else if (stage === job.stage) this.fail(job, stage === 'upload' ? 'Upload pending' : 'Photo unavailable');
        } catch {
            if (stage === job.stage) this.fail(job, 'Download failed');
        } finally {
            job.busy = false;
        }
    }

    complete(id) {
        const job = this.jobs.get(id);
        if (!job) return;
        Object.assign(job, {stage:'done', error:'', failed:false});
        this.jobs.delete(id);
    }
}
if (typeof module !== 'undefined') module.exports = PhotoRequests;

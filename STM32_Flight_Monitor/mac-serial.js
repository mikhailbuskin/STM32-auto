const { read } = require('node:fs');
const { promisify } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const readAsync = promisify(read);

// The Darwin binding opens O_NONBLOCK. Retry short reads directly so we
// don't depend on a USB driver's readable notification for sparse traffic.
module.exports = function pollingBinding(binding) {
    return {
        ...binding,
        async open(options) {
            const port = await binding.open(options);
            port.read = async function (buffer, offset, length) {
                while (port.isOpen) {
                    try {
                        const result = await readAsync(port.fd, buffer, offset, length, null);
                        if (result.bytesRead) return result;
                        throw Error('Serial device reached EOF');
                    } catch (error) {
                        if (!['EAGAIN', 'EWOULDBLOCK', 'EINTR'].includes(error.code)) throw error;
                    }
                    await delay(10);
                }
                throw Object.assign(Error('Serial port closed'), { canceled: true });
            };
            return port;
        }
    };
};

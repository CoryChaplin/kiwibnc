const crypto = require('crypto');

class Crypt {
    constructor(key) {
        this.setKey(key);
    }

    setKey(key) {
        this.key = new Buffer.from(key);
        // Separate key for seal()/unseal() integrity tags, derived so the encryption key itself
        // is never reused as a MAC key
        this.macKey = crypto.createHmac('sha256', this.key).update('kiwibnc-seal-mac-v1').digest();
    }

    encrypt(data) {
        // AES uses length of 16
        let iv = crypto.randomBytes(16);
        let cipher = crypto.createCipheriv('aes-256-cbc', this.key, iv);
        let encrypted = cipher.update(data);
    
        encrypted = Buffer.concat([encrypted, cipher.final()]);
        return iv.toString('hex') + ':' + encrypted.toString('hex');
    }

    decrypt(data) {
        let decrypted = '';
        try {
            let textParts = data.split(':');
            let iv = new Buffer.from(textParts.shift(), 'hex');
            let encryptedText = new Buffer.from(textParts.join(':'), 'hex');
            let decipher = crypto.createDecipheriv('aes-256-cbc', this.key, iv);
            decrypted = decipher.update(encryptedText);
            decrypted = Buffer.concat([decrypted, decipher.final()]);
            decrypted = decrypted.toString();
        } catch (err) {
            decrypted = '';
        }

        return decrypted;
    }

    // Encrypt and authenticate. Use this, not encrypt(), for anything handed to clients and
    // trusted when it comes back (eg. HTTP auth tokens): encrypt() is AES-CBC without integrity,
    // so a client can rewrite the IV and change the first plaintext block of a token it holds,
    // eg. turn its own "userid=67" into "userid=1".
    seal(data) {
        let encrypted = this.encrypt(data);
        return encrypted + ':' + this.mac(encrypted);
    }

    // Returns the plaintext of a seal()ed string, or '' if it was tampered with or is not one
    unseal(data) {
        if (typeof data !== 'string') {
            return '';
        }

        let idx = data.lastIndexOf(':');
        if (idx === -1) {
            return '';
        }

        let encrypted = data.substr(0, idx);
        let tag = Buffer.from(data.substr(idx + 1), 'hex');
        let expected = Buffer.from(this.mac(encrypted), 'hex');
        if (tag.length !== expected.length || !crypto.timingSafeEqual(tag, expected)) {
            return '';
        }

        return this.decrypt(encrypted);
    }

    mac(data) {
        return crypto.createHmac('sha256', this.macKey).update(data).digest('hex');
    }

    static generateKey() {
        let bytes = crypto.randomBytes(256);
        let bytesStr = bytes.toString('base64');
        return bytesStr.substr(0, 32);
    }
}

module.exports = Crypt;

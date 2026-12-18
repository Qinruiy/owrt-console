'use strict';

import { access } from 'fs';
import * as socket from 'socket';

const DOCKER_SOCK = '/var/run/docker.sock';
const API_VER = '/v1.47';
const BLOCKSIZE = 4096;
const POLL_TIMEOUT = 2500;

function urlencode(str) {
	let out = '';
	const s = `${str}`;
	for (let i = 0; i < length(s); i++) {
		const ch = substr(s, i, 1);
		if (match(ch, /^[A-Za-z0-9_.~-]$/)) out += ch;
		else out += sprintf('%%%02X', ord(ch));
	}
	return out;
}

function build_query(q) {
	if (!q || !length(keys(q))) return '';
	const parts = [];
	for (let k, v in q) {
		push(parts, `${urlencode(k)}=${urlencode(v)}`);
	}
	return '?' + join('&', parts);
}

function parse_headers(rawHead) {
	const headers = {};
	const lines = split(rawHead || '', /\r?\n/);
	for (let i = 1; i < length(lines); i++) {
		const idx = index(lines[i], ':');
		if (idx > 0) {
			const k = lc(trim(substr(lines[i], 0, idx)));
			const v = trim(substr(lines[i], idx + 1));
			headers[k] = v;
		}
	}
	return headers;
}

function read_exact_or_eof(sock, bufRef, wanted) {
	while (length(bufRef.data) < wanted) {
		const ready = socket.poll(POLL_TIMEOUT, [sock, socket.POLLIN]);
		if (!ready || !length(ready)) break;
		const chunk = sock.recv(BLOCKSIZE);
		if (!chunk || chunk === '') break;
		bufRef.data += chunk;
	}
}

function decode_chunked(sock, initial) {
	const bufRef = { data: initial || '' };
	const out = [];

	while (true) {
		let crlf = index(bufRef.data, '\r\n');
		while (crlf === -1) {
			const ready = socket.poll(POLL_TIMEOUT, [sock, socket.POLLIN]);
			if (!ready || !length(ready)) break;
			const chunk = sock.recv(BLOCKSIZE);
			if (!chunk || chunk === '') break;
			bufRef.data += chunk;
			crlf = index(bufRef.data, '\r\n');
		}
		if (crlf === -1) break;

		const sizeHex = split(substr(bufRef.data, 0, crlf), ';')[0];
		const size = hex(trim(sizeHex));
		bufRef.data = substr(bufRef.data, crlf + 2);
		if (!size || size <= 0) break;

		read_exact_or_eof(sock, bufRef, size + 2);
		push(out, substr(bufRef.data, 0, size));
		bufRef.data = length(bufRef.data) >= size + 2 ? substr(bufRef.data, size + 2) : '';
	}

	return join('', out);
}

function call_docker(method, path, query, payload) {
	if (!access(DOCKER_SOCK, 'r')) {
		return { ok: false, code: 503, body: null, error: 'Docker socket 尚未就緒' };
	}

	const addr = socket.sockaddr(DOCKER_SOCK);
	const sock = addr ? socket.create(addr.family, socket.SOCK_STREAM) : null;
	if (!sock) return { ok: false, code: 500, body: null, error: '無法建立 Unix socket' };

	if (!sock.connect(addr)) {
		sock.close();
		return { ok: false, code: 503, body: null, error: '無法連線至 Docker daemon' };
	}

	const qstr = build_query(query);
	const lines = [
		`${method} ${API_VER}${path}${qstr} HTTP/1.1`,
		'Host: localhost',
		'User-Agent: owrt-docker-ucode/1.0',
		'Connection: close'
	];

	let bodyStr = null;
	if (payload != null) {
		bodyStr = type(payload) == 'object' ? sprintf('%J', payload) : `${payload}`;
		push(lines, 'Content-Type: application/json');
		push(lines, `Content-Length: ${length(bodyStr)}`);
	}

	push(lines, '', '');
	sock.send(join('\r\n', lines));
	if (bodyStr != null) sock.send(bodyStr);

	let headBuf = '';
	let sepIdx = -1;
	while ((sepIdx = index(headBuf, '\r\n\r\n')) === -1) {
		const ready = socket.poll(POLL_TIMEOUT, [sock, socket.POLLIN]);
		if (!ready || !length(ready)) break;
		const chunk = sock.recv(BLOCKSIZE);
		if (!chunk || chunk === '') break;
		headBuf += chunk;
	}

	if (sepIdx === -1) {
		sock.close();
		return { ok: false, code: 504, body: null, error: 'Docker daemon 無回應' };
	}

	const rawHead = substr(headBuf, 0, sepIdx);
	let rest = substr(headBuf, sepIdx + 4);
	const headers = parse_headers(rawHead);

	const statusLine = split(rawHead, /\r?\n/)[0] || '';
	const statusM = match(statusLine, /HTTP\/\S+\s+(\d+)/);
	const code = statusM ? int(statusM[1]) : 0;

	let rawBody = '';
	if (lc(headers['transfer-encoding'] || '') == 'chunked') {
		rawBody = decode_chunked(sock, rest);
	} else if (headers['content-length'] != null) {
		const cl = int(headers['content-length']);
		const ref = { data: rest };
		read_exact_or_eof(sock, ref, cl);
		rawBody = substr(ref.data, 0, cl);
	} else {
		const chunks = [rest];
		while (true) {
			const ready = socket.poll(POLL_TIMEOUT, [sock, socket.POLLIN]);
			if (!ready || !length(ready)) break;
			const chunk = sock.recv(BLOCKSIZE);
			if (!chunk || chunk === '') break;
			push(chunks, chunk);
		}
		rawBody = join('', chunks);
	}

	sock.close();

	let parsedBody = rawBody;
	if (index(lc(headers['content-type'] || ''), 'application/json') != -1 && length(trim(rawBody)) > 0) {
		try {
			parsedBody = json(rawBody);
		} catch (e) {}
	}

	return {
		ok: code >= 200 && code < 300,
		code,
		body: parsedBody,
		error: (code >= 200 && code < 300) ? null : (parsedBody?.message || `HTTP ${code}`)
	};
}

function strip_docker_multiplex(raw) {
	if (type(raw) != 'string' || length(raw) === 0) return '';
	const n = length(raw);
	let pos = 0;
	const lines = [];

	// Docker multiplexed frame: [stream_type(1), 0, 0, 0, len_be(4), payload...]
	while (pos + 8 <= n) {
		const st = ord(raw, pos);
		const z1 = ord(raw, pos + 1);
		const z2 = ord(raw, pos + 2);
		const z3 = ord(raw, pos + 3);
		if ((st === 1 || st === 2) && z1 === 0 && z2 === 0 && z3 === 0) {
			const frameLen = (ord(raw, pos + 4) << 24) | (ord(raw, pos + 5) << 16) | (ord(raw, pos + 6) << 8) | ord(raw, pos + 7);
			pos += 8;
			if (frameLen > 0 && pos + frameLen <= n) {
				push(lines, substr(raw, pos, frameLen));
				pos += frameLen;
				continue;
			}
			push(lines, substr(raw, pos));
			pos = n;
			break;
		}
		return replace(raw, /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
	}

	if (pos < n) push(lines, substr(raw, pos));
	return replace(join('', lines), /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
}

const dockerMethods = {
	containers: {
		args: { all: true },
		call: function(req) {
			const all = req.args?.all === false ? 'false' : 'true';
			const res = call_docker('GET', '/containers/json', { all });
			return {
				ok: res.ok,
				code: res.code,
				containers: type(res.body) == 'array' ? res.body : [],
				error: res.error
			};
		}
	},

	container_action: {
		args: { id: '', action: '' },
		call: function(req) {
			const id = `${req.args?.id || ''}`;
			const action = `${req.args?.action || ''}`;
			if (!match(id, /^[A-Za-z0-9_.-]{1,128}$/)) return { ok: false, error: '無效的容器 ID' };
			if (!(action in ['start', 'stop', 'restart'])) return { ok: false, error: '不支援的操作' };

			const res = call_docker('POST', `/containers/${id}/${action}`, null, null);
			return { ok: res.ok, code: res.code, error: res.error };
		}
	},

	container_logs: {
		args: { id: '', tail: 100 },
		call: function(req) {
			const id = `${req.args?.id || ''}`;
			const tail = int(req.args?.tail || 100);
			if (!match(id, /^[A-Za-z0-9_.-]{1,128}$/)) return { ok: false, error: '無效的容器 ID' };

			const res = call_docker('GET', `/containers/${id}/logs`, {
				stdout: 'true',
				stderr: 'true',
				tail: tail > 0 && tail <= 500 ? `${tail}` : '100'
			});

			return {
				ok: res.ok,
				code: res.code,
				log: strip_docker_multiplex(res.body || ''),
				error: res.error
			};
		}
	},

	images: {
		call: function() {
			const res = call_docker('GET', '/images/json', {});
			return {
				ok: res.ok,
				code: res.code,
				images: type(res.body) == 'array' ? res.body : [],
				error: res.error
			};
		}
	}
};

return {
	'owrt.docker': dockerMethods
};

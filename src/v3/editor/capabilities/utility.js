/**
 * utility.* —— 编辑器 API 之外的基础工具（R34）
 * ---------------------------------------------------------------------------
 * 这些能力不读写 Scratch 项目、不依赖 HostAdapter，也不需要绑定项目：
 *   - utility.getTime          当前时间 / 日期 / 星期 / 时区（离线解析常见城市，未收录地区在线解析）
 *   - utility.getRegion        地区 / 城市地理信息（Open-Meteo 地理编码）
 *   - utility.getWeather       实时天气与短期预报（Open-Meteo，免密钥）
 *   - utility.counter          命名计数器（localStorage 持久化，内存兜底）
 *   - utility.convertUnit      计量单位换算（离线）
 *   - utility.convertCurrency  货币金额换算（open.er-api.com，失败回退 Frankfurter）
 *   - utility.calculate        安全算术表达式求值（离线，不使用 eval）
 *
 * 网络接口均为公开只读查询，不携带用户密钥；失败时返回 E_UPSTREAM_UNAVAILABLE
 * 并保留真实错误原因，不伪造查询结果。
 */

import {AgentError, ERROR_CODES} from '../../shared/errors.js';
import {
    CURRENCY_ALIASES,
    CURRENCY_SYMBOLS,
    UNIT_DEFINITIONS,
    findPlace,
    getGeocodeCandidates,
    listUnitCategorySummary,
    resolveUnit,
    weatherLabel,
    windDirectionLabel
} from './utilityData.js';
import {evaluateExpression, MAX_EXPRESSION_LENGTH} from './utilityCalc.js';

export const COUNTERS_STORAGE_KEY = 'sky-agent-counters-v1';

const GEOCODING_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const WEATHER_URL = 'https://api.open-meteo.com/v1/forecast';
const RATES_URL = 'https://open.er-api.com/v6/latest';
const FRANKFURTER_URL = 'https://api.frankfurter.dev/v1/latest';
const REQUEST_TIMEOUT_MS = 12000;
// 汇率主/备两个服务串行回退，各自限时 5 秒，保证在工具默认 12 秒超时前完成回退与报错
const CURRENCY_SERVICE_TIMEOUT_MS = 5000;

const invalid = (message, details = null) => new AgentError(ERROR_CODES.INPUT_INVALID, message, details);
const upstream = (message, details = null) => new AgentError(ERROR_CODES.UPSTREAM_UNAVAILABLE, message, details);

export const roundNumber = (value, precision = 12) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return value;
    if (value === 0) return 0;
    return Number(value.toPrecision(precision));
};

const numberText = (value, precision = 12) => {
    const rounded = roundNumber(value, precision);
    if (!Number.isFinite(rounded)) return String(value);
    return String(rounded);
};

const uniqueStrings = values => {
    const seen = new Set();
    const output = [];
    values.forEach(value => {
        const text = String(value == null ? '' : value).trim();
        if (!text || seen.has(text)) return;
        seen.add(text);
        output.push(text);
    });
    return output;
};

const buildPlaceLabel = ({name, admin1, admin2, country}) => uniqueStrings([name, admin1, admin2, country]).join('，');

const toStorageAdapter = storage => {
    if (!storage || typeof storage !== 'object') return null;
    if (typeof storage.getItem === 'function' && typeof storage.setItem === 'function') return storage;
    if (typeof storage.get === 'function' && typeof storage.set === 'function') {
        return {
            getItem: key => {
                const value = storage.get(key);
                return value === undefined ? null : String(value);
            },
            setItem: (key, value) => storage.set(key, String(value))
        };
    }
    return null;
};

const normalizeGeoResult = (item, index) => {
    const raw = item && typeof item === 'object' ? item : {};
    const name = String(raw.name || '').trim();
    const latitude = Number(raw.latitude);
    const longitude = Number(raw.longitude);
    const admin1 = String(raw.admin1 || '').trim();
    const admin2 = String(raw.admin2 || '').trim();
    const country = String(raw.country || '').trim();
    const countryCode = String(raw.country_code || '').trim().toUpperCase();
    const timezone = String(raw.timezone || '').trim();
    const result = {
        id: raw.id === undefined || raw.id === null ? `place-${index + 1}` : raw.id,
        name,
        latitude,
        longitude,
        timezone,
        ...(country ? {country} : {}),
        ...(countryCode ? {countryCode} : {}),
        ...(admin1 ? {admin1} : {}),
        ...(admin2 ? {admin2} : {}),
        ...(typeof raw.elevation === 'number' && Number.isFinite(raw.elevation) ? {elevation: raw.elevation} : {}),
        ...(typeof raw.population === 'number' && Number.isFinite(raw.population) ? {population: raw.population} : {}),
        label: buildPlaceLabel({name, admin1, admin2, country})
    };
    return result;
};

const isValidTimeZone = timeZone => {
    if (!timeZone || typeof timeZone !== 'string') return false;
    try {
        new Intl.DateTimeFormat('en-US', {timeZone}).format(new Date(0));
        return true;
    } catch (error) {
        return false;
    }
};

const isValidLocale = locale => {
    if (!locale || typeof locale !== 'string') return false;
    try {
        new Intl.DateTimeFormat(locale);
        return true;
    } catch (error) {
        return false;
    }
};

const getUtcOffsetMinutes = (timeZone, date) => {
    try {
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone,
            timeZoneName: 'longOffset',
            hour: '2-digit',
            hourCycle: 'h23'
        }).formatToParts(date);
        const zoneName = (parts.find(part => part.type === 'timeZoneName') || {}).value || '';
        if (zoneName === 'GMT' || zoneName === 'UTC') return 0;
        const match = zoneName.match(/^(?:GMT|UTC)([+-])(\d{2}):?(\d{2})$/);
        if (match) {
            return (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3]));
        }
    } catch (error) {
        // 某些旧运行时没有 longOffset，走下方逐字段计算
    }
    try {
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hourCycle: 'h23'
        }).formatToParts(date);
        const map = {};
        parts.forEach(part => {
            if (part.type !== 'literal') map[part.type] = part.value;
        });
        const asUtc = Date.UTC(
            Number(map.year),
            Number(map.month) - 1,
            Number(map.day),
            Number(map.hour),
            Number(map.minute),
            Number(map.second)
        );
        const wholeSecondTimestamp = date.getTime() - (date.getTime() % 1000);
        return Math.round((asUtc - wholeSecondTimestamp) / 60000);
    } catch (error) {
        return 0;
    }
};

const formatUtcOffset = minutes => {
    const sign = minutes >= 0 ? '+' : '-';
    const abs = Math.abs(minutes);
    return `UTC${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
};

const normalizeCurrency = raw => {
    const text = String(raw == null ? '' : raw).trim();
    if (!text) throw invalid('货币代码不能为空');
    if (Object.prototype.hasOwnProperty.call(CURRENCY_ALIASES, text)) return CURRENCY_ALIASES[text];
    const upper = text.toUpperCase();
    if (/^[A-Z]{3}$/.test(upper)) return upper;
    throw invalid(`无法识别货币「${text}」，请使用 ISO 4217 三位代码（如 CNY、USD、EUR）或常见中文名（如 人民币、美元、欧元）`, {currency: text});
};

const convertTemperature = (value, from, to) => {
    if (from === to) return value;
    let celsius;
    if (from === '°C') celsius = value;
    else if (from === '°F') celsius = (value - 32) * 5 / 9;
    else celsius = value - 273.15;
    if (to === '°C') return celsius;
    if (to === '°F') return celsius * 9 / 5 + 32;
    return celsius + 273.15;
};

const formatMoney = value => {
    if (!Number.isFinite(value)) return String(value);
    const abs = Math.abs(value);
    const digits = abs > 0 && abs < 0.01 ? 6 : 2;
    try {
        return new Intl.NumberFormat('en-US', {
            minimumFractionDigits: digits,
            maximumFractionDigits: digits
        }).format(value);
    } catch (error) {
        return value.toFixed(digits);
    }
};

/**
 * 创建一组基础工具能力；可注入 fetch / storage / now 以便单元测试。
 * @param {object} [options]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {Storage|Map|{getItem: Function, setItem: Function}|null} [options.storage]
 * @param {() => Date|number|string} [options.now]
 * @param {number} [options.timeoutMs]
 * @returns {Array<object>} CapabilityDescriptor[]
 */
export const createUtilityCapabilities = ({
    fetchImpl,
    storage,
    now = () => new Date(),
    timeoutMs = REQUEST_TIMEOUT_MS
} = {}) => {
    const fetchFn = typeof fetchImpl === 'function'
        ? fetchImpl
        : (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    const requestTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : REQUEST_TIMEOUT_MS;

    /* ── 网络请求 ─────────────────────────────────────────────── */

    const requestJson = async (url, {signal, errorPrefix = '网络服务', timeoutMs: requestOverrideMs} = {}) => {
        if (!fetchFn) {
            throw upstream('当前环境不支持网络请求（fetch 不可用）', {url});
        }
        if (signal && signal.aborted) {
            throw new AgentError(ERROR_CODES.CANCELLED, '操作已取消');
        }
        const effectiveTimeoutMs = Number.isFinite(requestOverrideMs) && requestOverrideMs > 0
            ? Math.floor(requestOverrideMs)
            : requestTimeoutMs;
        const controller = new AbortController();
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, effectiveTimeoutMs);
        const onParentAbort = () => controller.abort();
        if (signal) signal.addEventListener('abort', onParentAbort, {once: true});

        try {
            let response;
            try {
                response = await fetchFn(url, {
                    method: 'GET',
                    headers: {Accept: 'application/json'},
                    signal: controller.signal
                });
            } catch (error) {
                if (signal && signal.aborted) throw new AgentError(ERROR_CODES.CANCELLED, '操作已取消');
                if (timedOut || (error && error.name === 'AbortError')) {
                    const duration = effectiveTimeoutMs >= 1000 ? `${effectiveTimeoutMs / 1000} 秒` : `${effectiveTimeoutMs} 毫秒`;
                    throw upstream(`${errorPrefix}：请求超时（${duration}）`, {url});
                }
                throw upstream(`${errorPrefix}：网络不可用或请求失败（${error && error.message ? error.message : String(error)}）`, {url});
            }
            if (!response || response.ok === false) {
                const status = response && response.status;
                throw upstream(`${errorPrefix}：请求失败（HTTP ${status === undefined ? '未知' : status}）`, {
                    url,
                    status: status === undefined ? null : status
                });
            }
            try {
                return await response.json();
            } catch (error) {
                throw upstream(`${errorPrefix}：返回内容不是合法 JSON`, {
                    url,
                    status: response && response.status
                });
            }
        } finally {
            clearTimeout(timer);
            if (signal) signal.removeEventListener('abort', onParentAbort);
        }
    };

    const geocode = async (rawQuery, {count = 5, language = 'zh', signal} = {}) => {
        const query = String(rawQuery == null ? '' : rawQuery).trim();
        if (!query) throw invalid('地区名称不能为空');
        const candidates = getGeocodeCandidates(query);
        if (candidates.length === 0) throw invalid('地区名称不能为空');
        for (const candidate of candidates) {
            const params = new URLSearchParams({
                name: candidate,
                count: String(count),
                language,
                format: 'json'
            });
            const data = await requestJson(`${GEOCODING_URL}?${params.toString()}`, {
                signal,
                errorPrefix: '地区查询服务'
            });
            const rawResults = Array.isArray(data && data.results) ? data.results : [];
            const results = rawResults
                .map(normalizeGeoResult)
                .filter(item => item.name && Number.isFinite(item.latitude) && Number.isFinite(item.longitude));
            if (results.length > 0) {
                return {resolvedQuery: candidate, results};
            }
        }
        throw invalid(
            `未找到地区「${query}」。请尝试更完整或更通用的名称（如「常州」「Changzhou」「Tokyo」），或同时提供英文名。`,
            {query, tried: candidates}
        );
    };

    const resolveTimezoneForRegion = async (region, signal) => {
        const place = findPlace(region);
        if (place && place.timezone && isValidTimeZone(place.timezone)) {
            return {timezone: place.timezone, resolvedName: place.search || String(region).trim(), source: 'local'};
        }
        const geo = await geocode(region, {count: 1, language: 'zh', signal});
        const top = geo.results[0];
        if (!top || !top.timezone || !isValidTimeZone(top.timezone)) {
            throw invalid(`已找到地区「${region}」，但上游未返回有效时区，请改用 timezone 参数（如 Asia/Shanghai）`, {region});
        }
        return {timezone: top.timezone, resolvedName: top.label || top.name, source: 'geocoding'};
    };

    /* ── 计数器本地存储 ───────────────────────────────────────── */

    const explicitStorage = storage !== undefined;
    const externalAdapter = explicitStorage ? toStorageAdapter(storage) : null;
    let storageUnavailable = false;
    let fallbackCounters = {};

    const getActiveStorage = () => {
        if (storageUnavailable) return null;
        if (explicitStorage) return externalAdapter;
        try {
            if (typeof localStorage !== 'undefined' && localStorage &&
                typeof localStorage.getItem === 'function' && typeof localStorage.setItem === 'function') {
                return localStorage;
            }
        } catch (error) {
            // 隐私模式 / 禁用存储：使用内存兜底
        }
        return null;
    };

    const readCounters = () => {
        const adapter = getActiveStorage();
        if (adapter) {
            try {
                const raw = adapter.getItem(COUNTERS_STORAGE_KEY);
                if (!raw) return {values: {}, persisted: true};
                let parsed;
                try {
                    parsed = JSON.parse(raw);
                } catch (error) {
                    return {values: {}, persisted: true};
                }
                if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                    return {values: {}, persisted: true};
                }
                const values = {};
                Object.keys(parsed).forEach(key => {
                    const numeric = Number(parsed[key]);
                    if (Number.isFinite(numeric)) values[key] = numeric;
                });
                fallbackCounters = {...values};
                return {values, persisted: true};
            } catch (error) {
                storageUnavailable = true;
            }
        }
        return {values: {...fallbackCounters}, persisted: false};
    };

    const writeCounters = values => {
        fallbackCounters = {...values};
        const adapter = getActiveStorage();
        if (!adapter) return false;
        try {
            adapter.setItem(COUNTERS_STORAGE_KEY, JSON.stringify(values));
            return true;
        } catch (error) {
            storageUnavailable = true;
            return false;
        }
    };

    const normalizeCounterName = raw => {
        if (raw === undefined || raw === null) return 'default';
        const name = String(raw).trim();
        if (!name) throw invalid('计数器名称 name 不能为空');
        if (name.length > 64) throw invalid('计数器名称 name 不能超过 64 个字符', {length: name.length});
        return name;
    };

    /* ── 工具能力定义 ─────────────────────────────────────────── */

    const getTimeCapability = {
        id: 'utility.getTime',
        domain: 'utility',
        title: '查询当前时间与日期',
        description: '查询当前日期、时间、星期、UTC 偏移与时区。传 timezone（IANA，如 Asia/Shanghai、UTC）或 region（城市，如 常州、东京）；都不传用本机时区。未收录地区会调用公开地理编码解析时区。不要凭记忆编造当前时间。',
        inputSchema: {
            type: 'object',
            properties: {
                timezone: {type: 'string', minLength: 1, maxLength: 64, description: 'IANA 时区，如 Asia/Shanghai、UTC'},
                region: {type: 'string', minLength: 1, maxLength: 100, description: '地区/城市名，如 常州、东京'},
                locale: {type: 'string', minLength: 2, maxLength: 35, description: '显示语言，默认 zh-CN'}
            },
            additionalProperties: false
        },
        outputSchema: {
            type: 'object',
            required: ['timezone', 'utcOffset', 'utcOffsetMinutes', 'iso', 'local', 'date', 'time', 'weekday', 'formatted', 'timestamp'],
            properties: {
                timezone: {type: 'string'},
                utcOffset: {type: 'string'},
                utcOffsetMinutes: {type: 'integer'},
                iso: {type: 'string'},
                local: {type: 'string'},
                date: {type: 'string'},
                time: {type: 'string'},
                weekday: {type: 'string'},
                formatted: {type: 'string'},
                timestamp: {type: 'number'},
                region: {type: 'string'},
                timezoneSource: {type: 'string'}
            }
        },
        risk: 'read',
        requiresConfirm: false,
        events: [],
        handler: async (input, ctx) => {
            const requestedTimezone = input.timezone === undefined ? '' : String(input.timezone).trim();
            const requestedRegion = input.region === undefined ? '' : String(input.region).trim();
            const locale = input.locale === undefined ? 'zh-CN' : String(input.locale).trim();
            if (!isValidLocale(locale)) {
                throw invalid(`不支持的 locale 参数：${locale}`, {locale});
            }
            let timezone = '';
            let timezoneSource = '';
            let resolvedRegion = '';
            if (requestedTimezone) {
                if (!isValidTimeZone(requestedTimezone)) {
                    throw invalid(`无效的 IANA 时区：${requestedTimezone}。请使用如 Asia/Shanghai、America/New_York、UTC 的时区名`, {timezone: requestedTimezone});
                }
                timezone = requestedTimezone;
                timezoneSource = 'input';
                resolvedRegion = requestedRegion;
            } else if (requestedRegion) {
                const resolved = await resolveTimezoneForRegion(requestedRegion, ctx && ctx.signal);
                timezone = resolved.timezone;
                timezoneSource = resolved.source;
                resolvedRegion = requestedRegion;
            } else {
                let localTimezone = '';
                try {
                    localTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
                } catch (error) {
                    localTimezone = '';
                }
                timezone = isValidTimeZone(localTimezone) ? localTimezone : 'UTC';
                timezoneSource = 'local';
            }

            const provided = typeof now === 'function' ? now() : new Date();
            const date = provided instanceof Date ? new Date(provided.getTime()) : new Date(provided);
            if (Number.isNaN(date.getTime())) throw upstream('当前时间不可用：now() 返回了无效日期');

            const parts = new Intl.DateTimeFormat(locale, {
                timeZone: timezone,
                calendar: 'gregory',
                numberingSystem: 'latn',
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
                hourCycle: 'h23',
                weekday: 'long'
            }).formatToParts(date);
            const map = {};
            parts.forEach(part => {
                if (part.type !== 'literal') map[part.type] = part.value;
            });
            const datePart = `${map.year}-${map.month}-${map.day}`;
            const timePart = `${map.hour}:${map.minute}:${map.second}`;
            const weekday = map.weekday || '';
            const offsetMinutes = getUtcOffsetMinutes(timezone, date);
            const utcOffset = formatUtcOffset(offsetMinutes);
            const formatted = !locale.toLowerCase().startsWith('zh')
                ? `${new Intl.DateTimeFormat(locale, {timeZone: timezone, calendar: 'gregory', dateStyle: 'full', timeStyle: 'medium'}).format(date)} (${utcOffset})`
                : `${map.year}年${map.month}月${map.day}日 ${weekday} ${timePart}（${utcOffset}）`;

            return {
                ok: true,
                data: {
                    ...(resolvedRegion ? {region: resolvedRegion} : {}),
                    timezone,
                    timezoneSource,
                    utcOffset,
                    utcOffsetMinutes: offsetMinutes,
                    iso: date.toISOString(),
                    local: `${datePart} ${timePart}`,
                    date: datePart,
                    time: timePart,
                    weekday,
                    formatted,
                    timestamp: date.getTime()
                }
            };
        }
    };

    const getRegionCapability = {
        id: 'utility.getRegion',
        domain: 'utility',
        title: '查询地区信息',
        description: '查询地区/城市地理信息：标准名称、国家与省份、经纬度、IANA 时区、海拔与人口（上游提供时）。支持中英文地名（如 常州、Tokyo）；使用 Open-Meteo 公开地理编码。找不到返回 E_INPUT_INVALID，不编造坐标。',
        inputSchema: {
            type: 'object',
            properties: {
                query: {type: 'string', minLength: 1, maxLength: 100, description: '地区/城市名，如 常州、Tokyo'},
                count: {type: 'integer', minimum: 1, maximum: 10, description: '返回候选数 1–10，默认 5'},
                language: {type: 'string', enum: ['zh', 'en'], description: '结果语言，默认 zh'}
            },
            required: ['query'],
            additionalProperties: false
        },
        outputSchema: {
            type: 'object',
            required: ['query', 'resolvedQuery', 'total', 'results', 'source'],
            properties: {
                query: {type: 'string'},
                resolvedQuery: {type: 'string'},
                total: {type: 'integer', minimum: 0},
                results: {type: 'array', items: {type: 'object'}},
                source: {type: 'string'}
            }
        },
        risk: 'read',
        requiresConfirm: false,
        events: [],
        handler: async (input, ctx) => {
            const query = String(input.query || '').trim();
            if (!query) throw invalid('query 不能为空');
            const count = input.count === undefined ? 5 : input.count;
            const language = input.language || 'zh';
            const result = await geocode(query, {count, language, signal: ctx && ctx.signal});
            return {
                ok: true,
                data: {
                    query,
                    resolvedQuery: result.resolvedQuery,
                    total: result.results.length,
                    results: result.results,
                    source: 'open-meteo-geocoding'
                }
            };
        }
    };

    const getWeatherCapability = {
        id: 'utility.getWeather',
        domain: 'utility',
        title: '查询实时天气与预报',
        description: '查询实时天气与未来 1–7 天预报（温度、体感、湿度、降水、天气现象、风、日出日落）。传 region（如 常州、Tokyo）或 latitude+longitude；Open-Meteo 公开接口，默认 metric（°C、km/h、mm），可选 imperial。不要凭记忆编造天气。',
        inputSchema: {
            type: 'object',
            properties: {
                region: {type: 'string', minLength: 1, maxLength: 100, description: '地区/城市名，如 常州、Tokyo'},
                latitude: {type: 'number', minimum: -90, maximum: 90, description: '纬度，需与 longitude 同时提供'},
                longitude: {type: 'number', minimum: -180, maximum: 180, description: '经度，需与 latitude 同时提供'},
                days: {type: 'integer', minimum: 1, maximum: 7, description: '预报天数 1–7，默认 3'},
                units: {type: 'string', enum: ['metric', 'imperial'], description: '单位制，默认 metric'}
            },
            additionalProperties: false
        },
        outputSchema: {
            type: 'object',
            required: ['location', 'updatedAt', 'units', 'current', 'forecast', 'source'],
            properties: {
                location: {type: 'object'},
                updatedAt: {type: 'string'},
                timezoneAbbreviation: {type: 'string'},
                units: {type: 'object'},
                current: {type: 'object'},
                forecast: {type: 'array', items: {type: 'object'}},
                source: {type: 'string'},
                note: {type: 'string'}
            }
        },
        risk: 'read',
        requiresConfirm: false,
        events: [],
        handler: async (input, ctx) => {
            const region = input.region === undefined ? '' : String(input.region).trim();
            const hasLat = input.latitude !== undefined && input.latitude !== null;
            const hasLon = input.longitude !== undefined && input.longitude !== null;
            if (hasLat !== hasLon) {
                throw invalid('latitude 与 longitude 必须同时提供', {latitude: input.latitude, longitude: input.longitude});
            }
            if (!hasLat && !region) {
                throw invalid('请提供 region（地区名），或同时提供 latitude 与 longitude');
            }
            const days = input.days === undefined ? 3 : input.days;
            const unitsMode = input.units || 'metric';

            let geoPlace = null;
            let latitude;
            let longitude;
            if (hasLat && hasLon) {
                latitude = Number(input.latitude);
                longitude = Number(input.longitude);
                if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
                    !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
                    throw invalid('经纬度超出范围：latitude 需在 -90 到 90，longitude 需在 -180 到 180', {latitude, longitude});
                }
            } else {
                let geo;
                try {
                    geo = await geocode(region, {count: 1, language: 'zh', signal: ctx && ctx.signal});
                } catch (error) {
                    if (error instanceof AgentError && error.code === ERROR_CODES.INPUT_INVALID) {
                        throw invalid(`无法定位地区「${region}」：请换一个更通用的城市名，或直接提供 latitude 与 longitude`, {
                            region,
                            cause: error.message
                        });
                    }
                    throw error;
                }
                geoPlace = geo.results[0];
                latitude = geoPlace.latitude;
                longitude = geoPlace.longitude;
            }

            const params = new URLSearchParams({
                latitude: String(latitude),
                longitude: String(longitude),
                current: 'temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,weather_code,cloud_cover,wind_speed_10m,wind_direction_10m',
                daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset',
                timezone: 'auto',
                forecast_days: String(days)
            });
            if (unitsMode === 'imperial') {
                params.set('temperature_unit', 'fahrenheit');
                params.set('wind_speed_unit', 'mph');
                params.set('precipitation_unit', 'inch');
            }
            const data = await requestJson(`${WEATHER_URL}?${params.toString()}`, {
                signal: ctx && ctx.signal,
                errorPrefix: '天气服务'
            });
            const currentRaw = data && data.current;
            const dailyRaw = data && data.daily;
            if (!currentRaw || typeof currentRaw !== 'object' || !dailyRaw || typeof dailyRaw !== 'object') {
                throw upstream('天气服务返回数据不完整：缺少 current 或 daily 字段');
            }

            const effectiveLatitude = Number.isFinite(Number(data.latitude)) ? Number(data.latitude) : latitude;
            const effectiveLongitude = Number.isFinite(Number(data.longitude)) ? Number(data.longitude) : longitude;
            const fallbackName = geoPlace
                ? (geoPlace.label || geoPlace.name)
                : (region || `纬度 ${numberText(latitude, 6)}，经度 ${numberText(longitude, 6)}`);
            const location = {
                name: geoPlace ? geoPlace.name : fallbackName,
                ...(geoPlace && geoPlace.admin1 ? {admin1: geoPlace.admin1} : {}),
                ...(geoPlace && geoPlace.admin2 ? {admin2: geoPlace.admin2} : {}),
                ...(geoPlace && geoPlace.country ? {country: geoPlace.country} : {}),
                latitude: effectiveLatitude,
                longitude: effectiveLongitude,
                timezone: String(data.timezone || (geoPlace && geoPlace.timezone) || ''),
                ...(data.timezone_abbreviation ? {timezoneAbbreviation: String(data.timezone_abbreviation)} : {})
            };

            const apiUnits = data.current_units && typeof data.current_units === 'object' ? data.current_units : {};
            const defaultUnits = unitsMode === 'imperial'
                ? {temperature: '°F', windSpeed: 'mph', precipitation: 'inch'}
                : {temperature: '°C', windSpeed: 'km/h', precipitation: 'mm'};
            const unitsInfo = {
                temperature: apiUnits.temperature_2m || defaultUnits.temperature,
                windSpeed: apiUnits.wind_speed_10m || defaultUnits.windSpeed,
                precipitation: apiUnits.precipitation || defaultUnits.precipitation
            };

            const current = {
                time: String(currentRaw.time || ''),
                weather: weatherLabel(currentRaw.weather_code),
                weatherCode: currentRaw.weather_code === undefined ? null : currentRaw.weather_code,
                temperature: currentRaw.temperature_2m === undefined ? null : currentRaw.temperature_2m,
                apparentTemperature: currentRaw.apparent_temperature === undefined ? null : currentRaw.apparent_temperature,
                humidity: currentRaw.relative_humidity_2m === undefined ? null : currentRaw.relative_humidity_2m,
                precipitation: currentRaw.precipitation === undefined ? null : currentRaw.precipitation,
                cloudCover: currentRaw.cloud_cover === undefined ? null : currentRaw.cloud_cover,
                windSpeed: currentRaw.wind_speed_10m === undefined ? null : currentRaw.wind_speed_10m,
                windDirection: currentRaw.wind_direction_10m === undefined ? null : currentRaw.wind_direction_10m,
                windDirectionText: windDirectionLabel(currentRaw.wind_direction_10m),
                isDay: Boolean(currentRaw.is_day)
            };

            const dailyTimes = Array.isArray(dailyRaw.time) ? dailyRaw.time : [];
            const dailyCodes = Array.isArray(dailyRaw.weather_code) ? dailyRaw.weather_code : [];
            const dailyMax = Array.isArray(dailyRaw.temperature_2m_max) ? dailyRaw.temperature_2m_max : [];
            const dailyMin = Array.isArray(dailyRaw.temperature_2m_min) ? dailyRaw.temperature_2m_min : [];
            const dailyPop = Array.isArray(dailyRaw.precipitation_probability_max) ? dailyRaw.precipitation_probability_max : [];
            const dailySunrise = Array.isArray(dailyRaw.sunrise) ? dailyRaw.sunrise : [];
            const dailySunset = Array.isArray(dailyRaw.sunset) ? dailyRaw.sunset : [];
            const forecast = dailyTimes.slice(0, days).map((date, index) => ({
                date: String(date),
                weather: weatherLabel(dailyCodes[index]),
                weatherCode: dailyCodes[index] === undefined ? null : dailyCodes[index],
                temperatureMax: dailyMax[index] === undefined ? null : dailyMax[index],
                temperatureMin: dailyMin[index] === undefined ? null : dailyMin[index],
                precipitationProbabilityMax: dailyPop[index] === undefined ? null : dailyPop[index],
                sunrise: dailySunrise[index] === undefined ? null : dailySunrise[index],
                sunset: dailySunset[index] === undefined ? null : dailySunset[index]
            }));

            return {
                ok: true,
                data: {
                    location,
                    updatedAt: String(currentRaw.time || ''),
                    ...(data.timezone_abbreviation ? {timezoneAbbreviation: String(data.timezone_abbreviation)} : {}),
                    units: unitsInfo,
                    current,
                    forecast,
                    source: 'open-meteo',
                    note: '天气数据来自 Open-Meteo 公开接口；当前值为接口返回的最新实况/预报值。'
                }
            };
        }
    };

    const counterCapability = {
        id: 'utility.counter',
        domain: 'utility',
        title: '操作计数器',
        description: '操作本机持久化计数器（localStorage，按 name 区分，跨会话保留）。action：get / set / increment / decrement / reset / list / delete；name 默认 default；set 需 value，increment/decrement 可选 step（默认 1）。不读写 Scratch 项目，不占项目修订号。',
        inputSchema: {
            type: 'object',
            properties: {
                action: {type: 'string', enum: ['get', 'set', 'increment', 'decrement', 'reset', 'list', 'delete'], description: '操作类型'},
                name: {type: 'string', minLength: 1, maxLength: 64, description: '计数器名称，默认 default'},
                value: {type: 'number', description: 'set 的目标数值'},
                step: {type: 'number', description: 'increment/decrement 步长，默认 1'}
            },
            required: ['action'],
            additionalProperties: false
        },
        outputSchema: {
            type: 'object',
            required: ['action', 'persisted'],
            properties: {
                action: {type: 'string'},
                name: {type: 'string'},
                value: {type: 'number'},
                previous: {type: 'number'},
                step: {type: 'number'},
                exists: {type: 'boolean'},
                deleted: {type: 'boolean'},
                counters: {type: 'array', items: {type: 'object'}},
                total: {type: 'integer', minimum: 0},
                persisted: {type: 'boolean'}
            }
        },
        risk: 'write',
        requiresConfirm: false,
        events: [],
        handler: async input => {
            const action = input.action;
            if (action === 'list') {
                const {values, persisted} = readCounters();
                const counters = Object.keys(values)
                    .sort((a, b) => a.localeCompare(b, 'zh-CN'))
                    .map(name => ({name, value: values[name]}));
                return {
                    ok: true,
                    data: {action: 'list', counters, total: counters.length, persisted}
                };
            }

            const name = normalizeCounterName(input.name);
            const {values, persisted: readPersisted} = readCounters();
            const exists = Object.prototype.hasOwnProperty.call(values, name);
            const current = exists ? values[name] : 0;

            if (action === 'get') {
                return {
                    ok: true,
                    data: {action: 'get', name, value: current, exists, persisted: readPersisted}
                };
            }

            if (action === 'set') {
                if (input.value === undefined) throw invalid('set 操作需要提供 value');
                const numeric = Number(input.value);
                if (!Number.isFinite(numeric)) throw invalid('value 必须是有限数值');
                values[name] = roundNumber(numeric);
                const persisted = writeCounters(values);
                return {
                    ok: true,
                    data: {action: 'set', name, value: values[name], previous: current, persisted}
                };
            }

            if (action === 'increment' || action === 'decrement') {
                const step = input.step === undefined ? 1 : Number(input.step);
                if (!Number.isFinite(step)) throw invalid('step 必须是有限数值');
                const delta = action === 'increment' ? step : -step;
                values[name] = roundNumber(current + delta);
                const persisted = writeCounters(values);
                return {
                    ok: true,
                    data: {
                        action,
                        name,
                        value: values[name],
                        previous: current,
                        step,
                        persisted
                    }
                };
            }

            if (action === 'reset') {
                values[name] = 0;
                const persisted = writeCounters(values);
                return {
                    ok: true,
                    data: {action: 'reset', name, value: 0, previous: current, persisted}
                };
            }

            if (action === 'delete') {
                if (!exists) {
                    return {
                        ok: true,
                        data: {action: 'delete', name, deleted: false, persisted: readPersisted}
                    };
                }
                delete values[name];
                const persisted = writeCounters(values);
                return {
                    ok: true,
                    data: {action: 'delete', name, deleted: true, persisted}
                };
            }

            throw invalid(`不支持的计数器操作：${action}`);
        }
    };

    const convertUnitCapability = {
        id: 'utility.convertUnit',
        domain: 'utility',
        title: '换算计量单位',
        description: '离线换算计量单位，支持长度、质量、温度、面积、体积/容积、时间、速度、数据存储、压强、能量、角度。from/to 可用符号、英文或中文名（如 km、m、公里、℃、斤、GB）；跨分类或未知单位返回 E_INPUT_INVALID。',
        inputSchema: {
            type: 'object',
            properties: {
                value: {type: 'number', description: '待换算数值'},
                from: {type: 'string', minLength: 1, maxLength: 32, description: '原单位，如 km、℃、斤、GB'},
                to: {type: 'string', minLength: 1, maxLength: 32, description: '目标单位，如 m、°F、kg、MB'},
                category: {type: 'string', enum: Object.keys(UNIT_DEFINITIONS), description: '可选：分类，不传由 from 推断'}
            },
            required: ['value', 'from', 'to'],
            additionalProperties: false
        },
        outputSchema: {
            type: 'object',
            required: ['category', 'categoryLabel', 'value', 'from', 'to', 'result', 'formatted'],
            properties: {
                category: {type: 'string'},
                categoryLabel: {type: 'string'},
                value: {type: 'number'},
                from: {type: 'string'},
                to: {type: 'string'},
                result: {type: 'number'},
                formatted: {type: 'string'},
                note: {type: 'string'}
            }
        },
        risk: 'read',
        requiresConfirm: false,
        events: [],
        handler: async input => {
            const value = Number(input.value);
            if (!Number.isFinite(value)) throw invalid('value 必须是有限数值');
            const fromInfo = resolveUnit(input.from);
            if (!fromInfo) {
                throw invalid(`不支持的单位「${input.from}」。可用分类：${listUnitCategorySummary()}`, {unit: input.from});
            }
            const toInfo = resolveUnit(input.to);
            if (!toInfo) {
                throw invalid(`不支持的单位「${input.to}」。可用分类：${listUnitCategorySummary()}`, {unit: input.to});
            }
            let category = fromInfo.category;
            if (input.category !== undefined) {
                if (!Object.prototype.hasOwnProperty.call(UNIT_DEFINITIONS, input.category)) {
                    throw invalid(`不支持的单位分类「${input.category}」。可用分类：${listUnitCategorySummary()}`, {category: input.category});
                }
                if (fromInfo.category !== input.category) {
                    throw invalid(`单位「${input.from}」属于「${UNIT_DEFINITIONS[fromInfo.category].label}」，不是「${input.category}」`, {
                        unit: input.from,
                        actualCategory: fromInfo.category,
                        requestedCategory: input.category
                    });
                }
                category = input.category;
            }
            if (toInfo.category !== category) {
                const fromDef = UNIT_DEFINITIONS[fromInfo.category];
                const toDef = UNIT_DEFINITIONS[toInfo.category];
                throw invalid(
                    `不能把「${input.from}」（${fromDef.label}）换算为「${input.to}」（${toDef.label}）：两者不属于同一分类`,
                    {from: input.from, fromCategory: fromInfo.category, to: input.to, toCategory: toInfo.category}
                );
            }
            const definition = UNIT_DEFINITIONS[category];
            let rawResult;
            if (category === 'temperature') {
                rawResult = convertTemperature(value, fromInfo.unit, toInfo.unit);
            } else {
                rawResult = value * definition.units[fromInfo.unit].factor / definition.units[toInfo.unit].factor;
            }
            const result = roundNumber(rawResult);
            const formatted = `${numberText(value)} ${fromInfo.unit} = ${numberText(result)} ${toInfo.unit}`;
            return {
                ok: true,
                data: {
                    category,
                    categoryLabel: definition.label,
                    value,
                    from: fromInfo.unit,
                    to: toInfo.unit,
                    result,
                    formatted,
                    ...(definition.note ? {note: definition.note} : {})
                }
            };
        }
    };

    const convertCurrencyCapability = {
        id: 'utility.convertCurrency',
        domain: 'utility',
        title: '换算货币金额',
        description: '按最新公开参考汇率换算金额。from/to 用 ISO 4217 代码（CNY、USD、EUR…）或中文名（人民币、美元…）。优先 open.er-api.com，失败或不支持时回退 Frankfurter；同币种返回 1。汇率仅供参考，不要凭记忆编造。',
        inputSchema: {
            type: 'object',
            properties: {
                amount: {type: 'number', description: '待换算金额'},
                from: {type: 'string', minLength: 1, maxLength: 16, description: '原货币，如 CNY、人民币'},
                to: {type: 'string', minLength: 1, maxLength: 16, description: '目标货币，如 USD、美元'}
            },
            required: ['amount', 'from', 'to'],
            additionalProperties: false
        },
        outputSchema: {
            type: 'object',
            required: ['amount', 'from', 'to', 'rate', 'result', 'formatted', 'source'],
            properties: {
                amount: {type: 'number'},
                from: {type: 'string'},
                to: {type: 'string'},
                rate: {type: 'number'},
                result: {type: 'number'},
                formatted: {type: 'string'},
                rateDate: {type: 'string'},
                updatedAt: {type: 'string'},
                source: {type: 'string'},
                note: {type: 'string'}
            }
        },
        risk: 'read',
        requiresConfirm: false,
        events: [],
        handler: async (input, ctx) => {
            const amount = Number(input.amount);
            if (!Number.isFinite(amount)) throw invalid('amount 必须是有限数值');
            const from = normalizeCurrency(input.from);
            const to = normalizeCurrency(input.to);

            if (from === to) {
                const result = roundNumber(amount);
                return {
                    ok: true,
                    data: {
                        amount,
                        from,
                        to,
                        rate: 1,
                        result,
                        formatted: `${numberText(amount)} ${from} = ${formatMoney(result)} ${to}`,
                        source: 'same-currency',
                        note: '原货币与目标货币相同，无需换算。'
                    }
                };
            }

            const currencyRequestTimeoutMs = Math.min(requestTimeoutMs, CURRENCY_SERVICE_TIMEOUT_MS);
            const signal = ctx && ctx.signal;
            const fetchOpenEr = async () => {
                const data = await requestJson(`${RATES_URL}/${encodeURIComponent(from)}`, {
                    signal,
                    errorPrefix: '汇率服务',
                    timeoutMs: currencyRequestTimeoutMs
                });
                if (!data || data.result !== 'success' || !data.rates || typeof data.rates !== 'object') {
                    throw upstream(`汇率服务返回异常：无法获取 ${from} 的汇率`, {source: 'open.er-api.com'});
                }
                const rate = Number(data.rates[to]);
                if (!Number.isFinite(rate) || rate <= 0) {
                    throw invalid(`汇率服务暂不支持 ${from} → ${to} 的货币对`, {
                        source: 'open.er-api.com',
                        from,
                        to
                    });
                }
                const rateDate = data.time_last_update_unix
                    ? new Date(Number(data.time_last_update_unix) * 1000).toISOString().slice(0, 10)
                    : '';
                return {
                    rate,
                    source: 'open.er-api.com',
                    rateDate,
                    updatedAt: String(data.time_last_update_utc || '')
                };
            };

            const fetchFrankfurter = async () => {
                const params = new URLSearchParams({base: from, symbols: to});
                const data = await requestJson(`${FRANKFURTER_URL}?${params.toString()}`, {
                    signal,
                    errorPrefix: '备用汇率服务',
                    timeoutMs: currencyRequestTimeoutMs
                });
                const rate = data && data.rates ? Number(data.rates[to]) : NaN;
                if (!Number.isFinite(rate) || rate <= 0) {
                    throw invalid(`备用汇率服务不支持 ${from} → ${to} 的货币对`, {
                        source: 'api.frankfurter.dev',
                        from,
                        to
                    });
                }
                return {
                    rate,
                    source: 'api.frankfurter.dev',
                    rateDate: String(data.date || ''),
                    updatedAt: String(data.date || '')
                };
            };

            let quote = null;
            let primaryError = null;
            try {
                quote = await fetchOpenEr();
            } catch (error) {
                if (error instanceof AgentError && error.code === ERROR_CODES.CANCELLED) throw error;
                primaryError = error;
            }
            if (!quote) {
                try {
                    quote = await fetchFrankfurter();
                } catch (error) {
                    if (error instanceof AgentError && error.code === ERROR_CODES.CANCELLED) throw error;
                    const fallbackError = error;
                    const primaryMessage = primaryError && primaryError.message ? primaryError.message : '未知错误';
                    const fallbackMessage = fallbackError && fallbackError.message ? fallbackError.message : '未知错误';
                    const bothInvalid = primaryError instanceof AgentError &&
                        primaryError.code === ERROR_CODES.INPUT_INVALID &&
                        fallbackError instanceof AgentError &&
                        fallbackError.code === ERROR_CODES.INPUT_INVALID;
                    if (bothInvalid) {
                        throw invalid(`无法换算 ${from} → ${to}：主汇率服务与备用汇率服务均不支持该货币对或暂无数据`, {
                            from,
                            to,
                            attempts: [primaryMessage, fallbackMessage]
                        });
                    }
                    throw upstream(`汇率查询失败（主服务：${primaryMessage}；备用服务：${fallbackMessage}）`, {
                        from,
                        to,
                        attempts: [primaryMessage, fallbackMessage]
                    });
                }
            }

            const roundedRate = roundNumber(quote.rate, 10);
            const converted = roundNumber(amount * quote.rate, 12);
            return {
                ok: true,
                data: {
                    amount,
                    from,
                    to,
                    rate: roundedRate,
                    result: converted,
                    formatted: `${numberText(amount)} ${from} ≈ ${formatMoney(converted)} ${to}`,
                    ...(quote.rateDate ? {rateDate: quote.rateDate} : {}),
                    ...(quote.updatedAt ? {updatedAt: quote.updatedAt} : {}),
                    source: quote.source,
                    note: '汇率为公开参考汇率，仅供参考；实际交易以银行或支付机构为准。'
                }
            };
        }
    };

    const calculateCapability = {
        id: 'utility.calculate',
        domain: 'utility',
        title: '计算算术表达式',
        description: `安全计算算术表达式（不使用 eval）。支持 + - * / % ^、括号、pi/e/tau，以及 sqrt、abs、round、floor、ceil、sin、cos、tan、ln、log、log2、exp、pow、min、max、hypot 等函数；三角函数用弧度。最多 ${MAX_EXPRESSION_LENGTH} 字符；除零或非法输入返回 E_INPUT_INVALID。`,
        inputSchema: {
            type: 'object',
            properties: {
                expression: {type: 'string', minLength: 1, maxLength: MAX_EXPRESSION_LENGTH, description: '算术表达式，如 (12.5+3)*2^3'}
            },
            required: ['expression'],
            additionalProperties: false
        },
        outputSchema: {
            type: 'object',
            required: ['expression', 'result', 'formatted'],
            properties: {
                expression: {type: 'string'},
                result: {type: 'number'},
                formatted: {type: 'string'}
            }
        },
        risk: 'read',
        requiresConfirm: false,
        events: [],
        handler: async input => {
            const evaluated = evaluateExpression(input.expression);
            const result = roundNumber(evaluated.result);
            if (!Number.isFinite(result)) throw invalid('计算结果不是有限数值');
            return {
                ok: true,
                data: {
                    expression: evaluated.expression,
                    result,
                    formatted: `${evaluated.expression} = ${numberText(result)}`
                }
            };
        }
    };

    return Object.freeze([
        getTimeCapability,
        getRegionCapability,
        getWeatherCapability,
        counterCapability,
        convertUnitCapability,
        convertCurrencyCapability,
        calculateCapability
    ]);
};

export const UTILITY_CAPABILITIES = createUtilityCapabilities();
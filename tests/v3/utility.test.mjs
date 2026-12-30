/**
 * R34 基础工具（utility.*）测试
 *   - 注册与工具 schema：时间 / 地区 / 天气 / 计数器 / 单位换算 / 货币换算 / 算术
 *   - 离线能力：时间解析、单位换算、算术求值
 *   - 网络能力：Open-Meteo 地理编码 / 天气、open.er-api.com + Frankfurter 回退（全部 mock，不依赖外网）
 *   - 计数器持久化、降级与修订号隔离
 *   - 权限：任何权限模式无需绑定项目即可使用；系统提示注入基础工具说明
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
    ERROR_CODES,
    EventBus,
    RevisionTracker,
    CapabilityRegistry,
    createKernel,
    createPermissionPolicy,
    evaluatePermission,
    buildSystemPrompt,
    UTILITY_CAPABILITIES,
    createUtilityCapabilities
} from '../../src/v3/index.js';
import {TOOL_LABELS} from '../../src/ui/v4/agentActivity.js';

const FIXED_NOW = () => new Date('2026-12-20T10:30:00Z');
const UTILITY_IDS = [
    'utility.getTime',
    'utility.getRegion',
    'utility.getWeather',
    'utility.counter',
    'utility.convertUnit',
    'utility.convertCurrency',
    'utility.calculate'
];

const fakeStorage = () => {
    const map = new Map();
    return {
        map,
        getItem: key => (map.has(key) ? map.get(key) : null),
        setItem: (key, value) => {
            map.set(key, String(value));
        },
        removeItem: key => {
            map.delete(key);
        }
    };
};

const mockFetch = handler => {
    const wrapped = async (url, init = {}) => {
        wrapped.calls.push({url: String(url), init});
        return handler(String(url), init);
    };
    wrapped.calls = [];
    return wrapped;
};

const jsonResponse = (data, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => data
});

const createUtilityKernel = options => {
    const revisionTracker = new RevisionTracker(0);
    const eventBus = new EventBus();
    const registry = new CapabilityRegistry({revisionTracker, eventBus});
    registry.registerAll(createUtilityCapabilities(options));
    const kernel = createKernel({registry, revisionTracker, eventBus});
    return {kernel, revisionTracker, eventBus, registry};
};

const assertError = (result, code, pattern) => {
    assert.equal(result.ok, false, `expected error, got ${JSON.stringify(result).slice(0, 300)}`);
    assert.equal(result.error.code, code);
    if (pattern) assert.match(result.error.message, pattern);
};

const CHANGZHOU_GEOCODE = {
    results: [{
        id: 1815456,
        name: '常州市',
        latitude: 31.77359,
        longitude: 119.95401,
        timezone: 'Asia/Shanghai',
        country: '中国',
        country_code: 'CN',
        admin1: '江苏',
        admin2: '常州市',
        elevation: 9,
        population: 3290918
    }]
};

const weatherPayload = ({imperial = false, includeCurrent = true} = {}) => ({
    latitude: 31.81,
    longitude: 119.96,
    timezone: 'Asia/Shanghai',
    timezone_abbreviation: imperial ? 'GMT+8' : 'GMT+8',
    current_units: {
        temperature_2m: imperial ? '°F' : '°C',
        wind_speed_10m: imperial ? 'mph' : 'km/h',
        precipitation: imperial ? 'inch' : 'mm'
    },
    ...(includeCurrent ? {
        current: {
            time: '2026-12-20T18:00',
            temperature_2m: imperial ? 41 : 5.2,
            relative_humidity_2m: 60,
            apparent_temperature: imperial ? 35.8 : 2.1,
            is_day: 0,
            precipitation: 0,
            weather_code: 3,
            cloud_cover: 80,
            wind_speed_10m: 7,
            wind_direction_10m: 315
        }
    } : {}),
    daily: {
        time: ['2026-12-20', '2026-12-21', '2026-12-22'],
        weather_code: [3, 61, 0],
        temperature_2m_max: [7, 8, 10],
        temperature_2m_min: [-1, 0, 2],
        precipitation_probability_max: [20, 80, 0],
        sunrise: ['2026-12-20T06:55', '2026-12-21T06:55', '2026-12-22T06:56'],
        sunset: ['2026-12-20T16:59', '2026-12-21T17:00', '2026-12-22T17:00']
    }
});

/* ── 1. 注册与描述符 ──────────────────────────────────────────── */

test('utility.* 注册到默认内核，工具名、风险等级与活动标签完整', () => {
    const kernel = createKernel();
    const tools = kernel.listTools();
    const names = tools.map(tool => tool.name);
    UTILITY_IDS.forEach(id => {
        const name = id.replace('.', '__');
        assert.ok(names.includes(name), `missing tool ${name}`);
        const descriptor = kernel.registry.get(id);
        assert.ok(descriptor, `missing descriptor ${id}`);
        assert.equal(descriptor.domain, 'utility');
        assert.equal(descriptor.internal, undefined);
        assert.equal(descriptor.requiresConfirm, false);
        assert.equal(descriptor.risk, id === 'utility.counter' ? 'write' : 'read');
        assert.ok(TOOL_LABELS[id], `missing activity label ${id}`);
    });
    assert.equal(UTILITY_CAPABILITIES.length, UTILITY_IDS.length);
    const counterTool = tools.find(tool => tool.name === 'utility__counter');
    assert.equal(counterTool.capabilityId, 'utility.counter');
    assert.equal(counterTool.inputSchema.additionalProperties, false);
});

/* ── 2. 时间 ──────────────────────────────────────────────────── */

test('utility.getTime：离线解析城市时区、固定时间与 IANA 时区', async () => {
    let fetchCalled = 0;
    const {kernel} = createUtilityKernel({
        now: FIXED_NOW,
        fetchImpl: async () => {
            fetchCalled += 1;
            return jsonResponse({});
        }
    });

    const cn = await kernel.invoke('utility.getTime', {region: '常州市'});
    assert.equal(cn.ok, true);
    assert.equal(cn.data.timezone, 'Asia/Shanghai');
    assert.equal(cn.data.timezoneSource, 'local');
    assert.equal(cn.data.region, '常州市');
    assert.equal(cn.data.utcOffset, 'UTC+08:00');
    assert.equal(cn.data.utcOffsetMinutes, 480);
    assert.equal(cn.data.iso, '2026-12-20T10:30:00.000Z');
    assert.equal(cn.data.local, '2026-12-20 18:30:00');
    assert.equal(cn.data.date, '2026-12-20');
    assert.equal(cn.data.time, '18:30:00');
    assert.equal(cn.data.weekday, '星期日');
    assert.equal(cn.data.timestamp, Date.parse('2026-12-20T10:30:00Z'));
    assert.match(cn.data.formatted, /2026年12月20日 星期日 18:30:00（UTC\+08:00）/);
    assert.equal(fetchCalled, 0, '常见城市时区不应联网');

    const ny = await kernel.invoke('utility.getTime', {timezone: 'America/New_York', locale: 'en-US'});
    assert.equal(ny.ok, true);
    assert.equal(ny.data.timezone, 'America/New_York');
    assert.equal(ny.data.utcOffset, 'UTC-05:00');
    assert.equal(ny.data.utcOffsetMinutes, -300);
    assert.equal(ny.data.time, '05:30:00');
    assert.equal(ny.data.weekday, 'Sunday');
    assert.match(ny.data.formatted, /Sunday/);
    assert.equal(fetchCalled, 0);

    const utc = await kernel.invoke('utility.getTime', {timezone: 'UTC'});
    assert.equal(utc.ok, true);
    assert.equal(utc.data.utcOffset, 'UTC+00:00');
    assert.equal(utc.data.time, '10:30:00');
});

test('utility.getTime：未收录地区在线解析时区；非法时区/locale 返回 E_INPUT_INVALID', async () => {
    const fetchImpl = mockFetch(() => jsonResponse({
        results: [{name: '测试城', latitude: 35.6, longitude: 139.7, timezone: 'Asia/Tokyo', country: '日本'}]
    }));
    const {kernel} = createUtilityKernel({now: FIXED_NOW, fetchImpl});
    const result = await kernel.invoke('utility.getTime', {region: '测试城'});
    assert.equal(result.ok, true);
    assert.equal(result.data.timezone, 'Asia/Tokyo');
    assert.equal(result.data.timezoneSource, 'geocoding');
    assert.equal(result.data.time, '19:30:00');
    assert.equal(fetchImpl.calls.length, 1);
    assert.match(fetchImpl.calls[0].url, /geocoding-api\.open-meteo\.com/);
    assert.match(fetchImpl.calls[0].url, /name=%E6%B5%8B%E8%AF%95%E5%9F%8E|name=/);

    const badZone = await kernel.invoke('utility.getTime', {timezone: 'Mars/Olympus'});
    assertError(badZone, ERROR_CODES.INPUT_INVALID, /无效的 IANA 时区/);
    const badLocale = await kernel.invoke('utility.getTime', {timezone: 'UTC', locale: 'not a locale!!'});
    assertError(badLocale, ERROR_CODES.INPUT_INVALID, /locale/);
});

/* ── 3. 地区 ──────────────────────────────────────────────────── */

test('utility.getRegion：中文城市先走别名候选，结果归一化完整', async () => {
    const fetchImpl = mockFetch(url => {
        assert.match(url, /name=Changzhou/);
        assert.match(url, /count=2/);
        assert.match(url, /language=zh/);
        return jsonResponse(CHANGZHOU_GEOCODE);
    });
    const {kernel} = createUtilityKernel({fetchImpl});
    const result = await kernel.invoke('utility.getRegion', {query: '常州', count: 2});
    assert.equal(result.ok, true);
    assert.equal(result.data.query, '常州');
    assert.equal(result.data.resolvedQuery, 'Changzhou');
    assert.equal(result.data.total, 1);
    assert.equal(result.data.source, 'open-meteo-geocoding');
    const place = result.data.results[0];
    assert.equal(place.name, '常州市');
    assert.equal(place.country, '中国');
    assert.equal(place.countryCode, 'CN');
    assert.equal(place.admin1, '江苏');
    assert.equal(place.timezone, 'Asia/Shanghai');
    assert.equal(place.latitude, 31.77359);
    assert.equal(place.population, 3290918);
    assert.equal(place.label, '常州市，江苏，中国');
    assert.equal(fetchImpl.calls.length, 1);
});

test('utility.getRegion：候选词回退、空结果 E_INPUT_INVALID、HTTP/网络错误 E_UPSTREAM_UNAVAILABLE', async () => {
    const emptyFetch = mockFetch(() => jsonResponse({generationtime_ms: 0.1}));
    const {kernel: emptyKernel} = createUtilityKernel({fetchImpl: emptyFetch});
    const notFound = await emptyKernel.invoke('utility.getRegion', {query: '不存在的地名XYZ'});
    assertError(notFound, ERROR_CODES.INPUT_INVALID, /未找到地区/);
    assert.deepEqual(notFound.error.details.tried, ['不存在的地名XYZ']);
    assert.equal(emptyFetch.calls.length, 1);

    const fallbackFetch = mockFetch(url => {
        const name = new URL(url).searchParams.get('name');
        if (name === '不存在的城') return jsonResponse({});
        return jsonResponse(CHANGZHOU_GEOCODE);
    });
    const {kernel: fallbackKernel} = createUtilityKernel({fetchImpl: fallbackFetch});
    const fallback = await fallbackKernel.invoke('utility.getRegion', {query: '不存在的城市', language: 'en'});
    assert.equal(fallback.ok, true);
    assert.equal(fallback.data.resolvedQuery, '不存在的城市');
    assert.equal(fallbackFetch.calls.length, 2);

    const errorFetch = mockFetch(() => {
        throw new Error('offline');
    });
    const {kernel: errorKernel} = createUtilityKernel({fetchImpl: errorFetch});
    const network = await errorKernel.invoke('utility.getRegion', {query: 'Tokyo'});
    assertError(network, ERROR_CODES.UPSTREAM_UNAVAILABLE, /网络不可用或请求失败（offline）/);

    const httpFetch = mockFetch(() => jsonResponse({}, 502));
    const {kernel: httpKernel} = createUtilityKernel({fetchImpl: httpFetch});
    const httpError = await httpKernel.invoke('utility.getRegion', {query: 'Tokyo'});
    assertError(httpError, ERROR_CODES.UPSTREAM_UNAVAILABLE, /HTTP 502/);
    assert.equal(httpError.error.details.status, 502);
});

/* ── 4. 天气 ──────────────────────────────────────────────────── */

test('utility.getWeather：地区 → 地理编码 → 预报，字段与单位归一化', async () => {
    const fetchImpl = mockFetch(url => {
        if (url.includes('geocoding-api.open-meteo.com')) return jsonResponse(CHANGZHOU_GEOCODE);
        assert.match(url, /api\.open-meteo\.com\/v1\/forecast/);
        return jsonResponse(weatherPayload({imperial: url.includes('temperature_unit=fahrenheit')}));
    });
    const {kernel} = createUtilityKernel({fetchImpl});
    const result = await kernel.invoke('utility.getWeather', {region: '常州', days: 2, units: 'imperial'});
    assert.equal(result.ok, true);
    assert.equal(fetchImpl.calls.length, 2);
    const forecastUrl = fetchImpl.calls[1].url;
    assert.match(forecastUrl, /temperature_unit=fahrenheit/);
    assert.match(forecastUrl, /wind_speed_unit=mph/);
    assert.match(forecastUrl, /precipitation_unit=inch/);
    assert.match(forecastUrl, /forecast_days=2/);
    assert.match(forecastUrl, /timezone=auto/);
    const data = result.data;
    assert.equal(data.source, 'open-meteo');
    assert.equal(data.location.name, '常州市');
    assert.equal(data.location.admin1, '江苏');
    assert.equal(data.location.country, '中国');
    assert.equal(data.location.timezone, 'Asia/Shanghai');
    assert.equal(data.location.latitude, 31.81);
    assert.deepEqual(data.units, {temperature: '°F', windSpeed: 'mph', precipitation: 'inch'});
    assert.equal(data.updatedAt, '2026-12-20T18:00');
    assert.equal(data.current.weather, '阴');
    assert.equal(data.current.weatherCode, 3);
    assert.equal(data.current.temperature, 41);
    assert.equal(data.current.windDirectionText, '西北');
    assert.equal(data.current.isDay, false);
    assert.equal(data.forecast.length, 2);
    assert.deepEqual(data.forecast[0], {
        date: '2026-12-20',
        weather: '阴',
        weatherCode: 3,
        temperatureMax: 7,
        temperatureMin: -1,
        precipitationProbabilityMax: 20,
        sunrise: '2026-12-20T06:55',
        sunset: '2026-12-20T16:59'
    });
    assert.equal(data.forecast[1].weather, '小雨');
});

test('utility.getWeather：直接经纬度不调用地理编码；参数校验与上游异常分类', async () => {
    const fetchImpl = mockFetch(url => {
        assert.doesNotMatch(url, /geocoding-api/);
        return jsonResponse(weatherPayload());
    });
    const {kernel} = createUtilityKernel({fetchImpl});
    const result = await kernel.invoke('utility.getWeather', {latitude: 31.8, longitude: 119.9});
    assert.equal(result.ok, true);
    assert.equal(fetchImpl.calls.length, 1);
    assert.match(fetchImpl.calls[0].url, /latitude=31.8/);
    assert.match(fetchImpl.calls[0].url, /longitude=119.9/);
    assert.match(fetchImpl.calls[0].url, /forecast_days=3/);
    assert.equal(result.data.location.name, '纬度 31.8，经度 119.9');
    assert.deepEqual(result.data.units, {temperature: '°C', windSpeed: 'km/h', precipitation: 'mm'});
    assert.equal(result.data.current.apparentTemperature, 2.1);

    const onlyLat = await kernel.invoke('utility.getWeather', {latitude: 31.8});
    assertError(onlyLat, ERROR_CODES.INPUT_INVALID, /必须同时提供/);
    const neither = await kernel.invoke('utility.getWeather', {});
    assertError(neither, ERROR_CODES.INPUT_INVALID, /请提供 region/);
    const outOfRange = await kernel.invoke('utility.getWeather', {latitude: 120, longitude: 10});
    assertError(outOfRange, ERROR_CODES.INPUT_INVALID, /不能大于 90/);
    const badDays = await kernel.invoke('utility.getWeather', {latitude: 31.8, longitude: 119.9, days: 9});
    assertError(badDays, ERROR_CODES.INPUT_INVALID, /不能大于 7/);

    const noPlaceFetch = mockFetch(() => jsonResponse({}));
    const {kernel: noPlaceKernel} = createUtilityKernel({fetchImpl: noPlaceFetch});
    const noPlace = await noPlaceKernel.invoke('utility.getWeather', {region: '不存在的地名XYZ'});
    assertError(noPlace, ERROR_CODES.INPUT_INVALID, /无法定位地区/);

    const brokenFetch = mockFetch(() => jsonResponse(weatherPayload({includeCurrent: false})));
    const {kernel: brokenKernel} = createUtilityKernel({fetchImpl: brokenFetch});
    const broken = await brokenKernel.invoke('utility.getWeather', {latitude: 31.8, longitude: 119.9});
    assertError(broken, ERROR_CODES.UPSTREAM_UNAVAILABLE, /数据不完整/);
});

test('utility.getWeather：上游不响应时按超时返回 E_UPSTREAM_UNAVAILABLE', async () => {
    const hangingFetch = mockFetch((url, init) => new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
        }, {once: true});
    }));
    const {kernel} = createUtilityKernel({fetchImpl: hangingFetch, timeoutMs: 40});
    const result = await kernel.invoke('utility.getWeather', {latitude: 31.8, longitude: 119.9});
    assertError(result, ERROR_CODES.UPSTREAM_UNAVAILABLE, /请求超时（40 毫秒）/);
});

/* ── 5. 计数器 ────────────────────────────────────────────────── */

test('utility.counter：增删改查、默认名称、小数精度与 localStorage 持久化', async () => {
    const storage = fakeStorage();
    const {kernel, revisionTracker, eventBus} = createUtilityKernel({storage});
    let revisionEvents = 0;
    eventBus.on('revision.changed', () => {
        revisionEvents += 1;
    });

    const defaultInc = await kernel.invoke('utility.counter', {action: 'increment'});
    assert.equal(defaultInc.ok, true);
    assert.equal(defaultInc.data.name, 'default');
    assert.equal(defaultInc.data.value, 1);
    assert.equal(defaultInc.data.persisted, true);

    const inc = await kernel.invoke('utility.counter', {action: 'increment', name: ' 步数 ', step: 2.5});
    assert.equal(inc.ok, true);
    assert.equal(inc.data.name, '步数');
    assert.equal(inc.data.value, 2.5);
    assert.equal(inc.data.previous, 0);
    assert.equal(inc.data.step, 2.5);

    const dec = await kernel.invoke('utility.counter', {action: 'decrement', name: '步数', step: 0.5});
    assert.equal(dec.data.value, 2);
    const set = await kernel.invoke('utility.counter', {action: 'set', name: '步数', value: 10});
    assert.equal(set.data.value, 10);
    assert.equal(set.data.previous, 2);
    const got = await kernel.invoke('utility.counter', {action: 'get', name: '步数'});
    assert.equal(got.data.value, 10);
    assert.equal(got.data.exists, true);
    const reset = await kernel.invoke('utility.counter', {action: 'reset', name: '步数'});
    assert.equal(reset.data.value, 0);
    assert.equal(reset.data.previous, 10);

    // 0.1 + 0.2 不应出现浮点尾巴
    const decimal = await kernel.invoke('utility.counter', {action: 'set', name: '小数', value: 0.1});
    assert.equal(decimal.ok, true);
    const decimalInc = await kernel.invoke('utility.counter', {action: 'increment', name: '小数', step: 0.2});
    assert.equal(decimalInc.data.value, 0.3);

    const list = await kernel.invoke('utility.counter', {action: 'list'});
    assert.equal(list.ok, true);
    assert.equal(list.data.total, 3);
    assert.deepEqual(list.data.counters.map(item => item.name).sort(), ['default', '步数', '小数'].sort());
    assert.equal(list.data.persisted, true);

    // 直接检查真正写入的存储内容
    const stored = JSON.parse(storage.getItem('sky-agent-counters-v1'));
    assert.equal(stored.default, 1);
    assert.equal(stored['步数'], 0);
    assert.equal(stored['小数'], 0.3);

    // 修改计数器不应推进项目修订号、不应发 revision.changed、不应要求 baseRev
    assert.equal(revisionTracker.get(), 0);
    assert.equal(kernel.getRevision(), 0);
    assert.equal(revisionEvents, 0);
    assert.equal(defaultInc.revision, 0);

    const missing = await kernel.invoke('utility.counter', {action: 'get', name: '不存在'});
    assert.equal(missing.data.exists, false);
    assert.equal(missing.data.value, 0);
    const delMissing = await kernel.invoke('utility.counter', {action: 'delete', name: '不存在'});
    assert.equal(delMissing.data.deleted, false);
    const del = await kernel.invoke('utility.counter', {action: 'delete', name: '步数'});
    assert.equal(del.data.deleted, true);
    const afterDelete = await kernel.invoke('utility.counter', {action: 'get', name: '步数'});
    assert.equal(afterDelete.data.exists, false);

    // 新实例共享同一存储：数据仍在
    const {kernel: kernel2} = createUtilityKernel({storage});
    const persisted = await kernel2.invoke('utility.counter', {action: 'get', name: 'default'});
    assert.equal(persisted.data.value, 1);
    assert.equal(persisted.data.persisted, true);

    // 参数错误
    const noValue = await kernel.invoke('utility.counter', {action: 'set', name: 'x'});
    assertError(noValue, ERROR_CODES.INPUT_INVALID, /需要提供 value/);
    const badAction = await kernel.invoke('utility.counter', {action: 'explode'});
    assertError(badAction, ERROR_CODES.INPUT_INVALID, /必须是/);
});

test('utility.counter：存储抛错时降级内存并标记 persisted:false，不阻断后续操作', async () => {
    const brokenStorage = {
        getItem: () => {
            throw new Error('SecurityError');
        },
        setItem: () => {
            throw new Error('SecurityError');
        }
    };
    const {kernel} = createUtilityKernel({storage: brokenStorage});
    const first = await kernel.invoke('utility.counter', {action: 'increment', name: '内存'});
    assert.equal(first.ok, true);
    assert.equal(first.data.value, 1);
    assert.equal(first.data.persisted, false);
    const second = await kernel.invoke('utility.counter', {action: 'increment', name: '内存'});
    assert.equal(second.data.value, 2);
    assert.equal(second.data.persisted, false);
    const got = await kernel.invoke('utility.counter', {action: 'get', name: '内存'});
    assert.equal(got.data.value, 2);
    assert.equal(got.data.exists, true);
});

/* ── 6. 单位换算 ──────────────────────────────────────────────── */

test('utility.convertUnit：长度 / 温度 / 质量 / 数据 / 面积 / 速度与中文别名', async () => {
    const {kernel} = createUtilityKernel();
    const cases = [
        [{value: 1, from: 'km', to: 'm'}, 'length', 1000],
        [{value: 1, from: '公里', to: '米'}, 'length', 1000],
        [{value: 1, from: 'mi', to: 'km'}, 'length', 1.609344],
        [{value: 1, from: '尺', to: 'cm'}, 'length', 33.3333333333],
        [{value: 0, from: '℃', to: '°F'}, 'temperature', 32],
        [{value: 212, from: '°F', to: '°C'}, 'temperature', 100],
        [{value: 100, from: 'K', to: '℃'}, 'temperature', -173.15],
        [{value: 1, from: 'kg', to: '斤'}, 'mass', 2],
        [{value: 1, from: '两', to: 'g'}, 'mass', 50],
        [{value: 1, from: 'lb', to: 'kg'}, 'mass', 0.45359237],
        [{value: 1, from: 'GB', to: 'MB'}, 'data', 1024],
        [{value: 1, from: 'GB', to: 'B'}, 'data', 1073741824],
        [{value: 1, from: '公顷', to: '平方米'}, 'area', 10000],
        [{value: 1, from: '亩', to: '平方米'}, 'area', 666.666666667],
        [{value: 60, from: 'km/h', to: 'm/s'}, 'speed', 16.6666666667],
        [{value: 1, from: 'kWh', to: 'J'}, 'energy', 3600000],
        [{value: 1, from: 'atm', to: 'Pa'}, 'pressure', 101325],
        [{value: 180, from: '度', to: 'rad'}, 'angle', 3.14159265359],
        [{value: 1, from: '小时', to: '分钟'}, 'time', 60]
    ];
    for (const [input, category, expected] of cases) {
        const result = await kernel.invoke('utility.convertUnit', input);
        assert.equal(result.ok, true, `failed: ${JSON.stringify(input)} -> ${JSON.stringify(result)}`);
        assert.equal(result.data.category, category, JSON.stringify(input));
        assert.equal(result.data.result, expected, JSON.stringify(input));
        assert.match(result.data.formatted, /=/);
    }

    const dataResult = await kernel.invoke('utility.convertUnit', {value: 1, from: 'GB', to: 'MB'});
    assert.match(dataResult.data.note, /1024 进制/);
    assert.equal(dataResult.data.categoryLabel, '数据存储');

    const explicit = await kernel.invoke('utility.convertUnit', {value: 2, from: 'm', to: 'cm', category: 'length'});
    assert.equal(explicit.ok, true);
    assert.equal(explicit.data.result, 200);
});

test('utility.convertUnit：跨分类、未知单位、分类冲突返回 E_INPUT_INVALID', async () => {
    const {kernel} = createUtilityKernel();
    const cross = await kernel.invoke('utility.convertUnit', {value: 1, from: 'km', to: 'kg'});
    assertError(cross, ERROR_CODES.INPUT_INVALID, /不属于同一分类/);
    assert.equal(cross.error.details.fromCategory, 'length');
    assert.equal(cross.error.details.toCategory, 'mass');

    const unknown = await kernel.invoke('utility.convertUnit', {value: 1, from: '光年', to: 'm'});
    assertError(unknown, ERROR_CODES.INPUT_INVALID, /不支持的单位/);
    const unknownTo = await kernel.invoke('utility.convertUnit', {value: 1, from: 'm', to: '光年'});
    assertError(unknownTo, ERROR_CODES.INPUT_INVALID, /不支持的单位/);

    const mismatch = await kernel.invoke('utility.convertUnit', {value: 1, from: 'm', to: 'kg', category: 'mass'});
    assertError(mismatch, ERROR_CODES.INPUT_INVALID, /属于「长度」/);
    const badCategory = await kernel.invoke('utility.convertUnit', {value: 1, from: 'm', to: 'cm', category: 'volume'});
    assertError(badCategory, ERROR_CODES.INPUT_INVALID, /属于「长度」/);
});

/* ── 7. 货币换算 ──────────────────────────────────────────────── */

test('utility.convertCurrency：同币种直接返回，主服务成功并识别中文别名', async () => {
    const fetchImpl = mockFetch(url => {
        assert.equal(url, 'https://open.er-api.com/v6/latest/CNY');
        return jsonResponse({
            result: 'success',
            base_code: 'CNY',
            time_last_update_unix: 1797724951,
            time_last_update_utc: 'Sun, 20 Dec 2026 00:02:31 +0000',
            rates: {USD: 0.15, EUR: 0.13}
        });
    });
    const {kernel} = createUtilityKernel({fetchImpl});

    const same = await kernel.invoke('utility.convertCurrency', {amount: 88, from: '人民币', to: 'cny'});
    assert.equal(same.ok, true);
    assert.equal(same.data.source, 'same-currency');
    assert.equal(same.data.rate, 1);
    assert.equal(same.data.result, 88);
    assert.equal(fetchImpl.calls.length, 0);

    const converted = await kernel.invoke('utility.convertCurrency', {amount: 100, from: '人民币', to: '美元'});
    assert.equal(converted.ok, true);
    assert.equal(converted.data.from, 'CNY');
    assert.equal(converted.data.to, 'USD');
    assert.equal(converted.data.rate, 0.15);
    assert.equal(converted.data.result, 15);
    assert.equal(converted.data.source, 'open.er-api.com');
    assert.match(converted.data.formatted, /100 CNY ≈ 15\.00 USD/);
    assert.match(converted.data.rateDate, /^2026-12-20$/);
    assert.equal(converted.data.updatedAt, 'Sun, 20 Dec 2026 00:02:31 +0000');
    assert.match(converted.data.note, /仅供参考/);
    assert.equal(fetchImpl.calls.length, 1);

    const invalid = await kernel.invoke('utility.convertCurrency', {amount: 10, from: 'ABC元', to: 'USD'});
    assertError(invalid, ERROR_CODES.INPUT_INVALID, /无法识别货币/);
});

test('utility.convertCurrency：主服务网络失败或不支持货币对时回退 Frankfurter', async () => {
    const networkFallbackFetch = mockFetch((url, init) => {
        if (url.includes('open.er-api.com')) return Promise.reject(new Error('offline'));
        assert.match(url, /^https:\/\/api\.frankfurter\.dev\/v1\/latest\?base=CNY&symbols=USD$/);
        return jsonResponse({amount: 1, base: 'CNY', date: '2026-12-18', rates: {USD: 0.14917}});
    });
    const {kernel: k1} = createUtilityKernel({fetchImpl: networkFallbackFetch});
    const fallback = await k1.invoke('utility.convertCurrency', {amount: 100, from: 'CNY', to: 'USD'});
    assert.equal(fallback.ok, true);
    assert.equal(fallback.data.source, 'api.frankfurter.dev');
    assert.equal(fallback.data.rate, 0.14917);
    assert.equal(fallback.data.result, 14.917);
    assert.match(fallback.data.formatted, /100 CNY ≈ 14\.92 USD/);
    assert.equal(fallback.data.rateDate, '2026-12-18');
    assert.equal(networkFallbackFetch.calls.length, 2);

    const unsupportedFallbackFetch = mockFetch(url => {
        if (url.includes('open.er-api.com')) {
            return jsonResponse({result: 'success', rates: {EUR: 0.13}, time_last_update_unix: 1797724951});
        }
        return jsonResponse({amount: 1, base: 'CNY', date: '2026-12-18', rates: {JPY: 21.5}});
    });
    const {kernel: k2} = createUtilityKernel({fetchImpl: unsupportedFallbackFetch});
    const pairFallback = await k2.invoke('utility.convertCurrency', {amount: 10, from: 'CNY', to: 'JPY'});
    assert.equal(pairFallback.ok, true);
    assert.equal(pairFallback.data.source, 'api.frankfurter.dev');
    assert.equal(pairFallback.data.result, 215);
    assert.equal(unsupportedFallbackFetch.calls.length, 2);
});

test('utility.convertCurrency：主服务超时无响应时中止并回退 Frankfurter', async () => {
    let primarySignal = null;
    const timeoutFallbackFetch = mockFetch((url, init) => {
        if (url.includes('open.er-api.com')) {
            primarySignal = init.signal;
            return new Promise((resolve, reject) => {
                init.signal.addEventListener('abort', () => {
                    const error = new Error('aborted');
                    error.name = 'AbortError';
                    reject(error);
                }, {once: true});
            });
        }
        assert.match(url, /^https:\/\/api\.frankfurter\.dev\/v1\/latest\?base=CNY&symbols=USD$/);
        return jsonResponse({amount: 1, base: 'CNY', date: '2026-12-18', rates: {USD: 0.15}});
    });
    const {kernel} = createUtilityKernel({fetchImpl: timeoutFallbackFetch, timeoutMs: 40});
    const result = await kernel.invoke('utility.convertCurrency', {amount: 100, from: 'CNY', to: 'USD'});
    assert.equal(result.ok, true);
    assert.equal(result.data.source, 'api.frankfurter.dev');
    assert.equal(result.data.rate, 0.15);
    assert.equal(result.data.result, 15);
    assert.equal(timeoutFallbackFetch.calls.length, 2);
    assert.equal(primarySignal.aborted, true);
});

test('utility.convertCurrency：双服务都失败时区分不支持货币对与网络故障', async () => {
    const bothUnsupported = mockFetch(url => {
        if (url.includes('open.er-api.com')) return jsonResponse({result: 'success', rates: {EUR: 1}});
        return jsonResponse({amount: 1, base: 'CNY', rates: {}});
    });
    const {kernel: k1} = createUtilityKernel({fetchImpl: bothUnsupported});
    const unsupported = await k1.invoke('utility.convertCurrency', {amount: 10, from: 'CNY', to: 'ZZZ'});
    assertError(unsupported, ERROR_CODES.INPUT_INVALID, /均不支持该货币对或暂无数据/);
    assert.equal(unsupported.error.details.attempts.length, 2);

    const bothNetwork = mockFetch(() => Promise.reject(new Error('offline')));
    const {kernel: k2} = createUtilityKernel({fetchImpl: bothNetwork});
    const network = await k2.invoke('utility.convertCurrency', {amount: 10, from: 'CNY', to: 'USD'});
    assertError(network, ERROR_CODES.UPSTREAM_UNAVAILABLE, /汇率查询失败/);
    assert.equal(network.error.details.attempts.length, 2);
    assert.match(network.error.details.attempts[0], /离线|offline|网络不可用/);
});

/* ── 8. 算术计算 ──────────────────────────────────────────────── */

test('utility.calculate：优先级 / 结合性 / 括号 / 函数 / 常量 / 全角符号', async () => {
    const {kernel} = createUtilityKernel();
    const cases = [
        ['(12.5 + 3) * 2^3', 124],
        ['-2^2', -4],
        ['(-2)^2', 4],
        ['2^3^2', 512],
        ['2^-3', 0.125],
        ['2**3', 8],
        ['10 % 3', 1],
        ['sqrt(2) * 100', 141.421356237],
        ['min(3, 1, 2) + max(4, 6)', 7],
        ['pow(2, 10)', 1024],
        ['ln(e)', 1],
        ['log(1000)', 3],
        ['log2(1024)', 10],
        ['hypot(3, 4)', 5],
        ['（2 + 3）× 2', 10],
        ['12 ÷ 4 − 1', 2],
        ['abs(-3.5) + floor(2.9)', 5.5]
    ];
    for (const [expression, expected] of cases) {
        const result = await kernel.invoke('utility.calculate', {expression});
        assert.equal(result.ok, true, `${expression} -> ${JSON.stringify(result)}`);
        assert.equal(result.data.result, expected, expression);
        assert.match(result.data.formatted, /=/);
    }
});

test('utility.calculate：除零、定义域错误、非法字符与代码注入均被拒绝', async () => {
    const {kernel} = createUtilityKernel();
    const cases = [
        ['1 / 0', /不能除以 0/],
        ['10 % 0', /不能对 0 取余/],
        ['sqrt(-1)', /不是有限数值|定义域/],
        ['ln(0)', /不是有限数值|定义域/],
        ['eval(1)', /不支持的函数或常量/],
        ['process.exit(0)', /无法识别的字符/],
        ['2 & 3', /无法识别的字符/],
        ['1 2', /多余内容/],
        ['(1 + 2', /缺少右括号/],
        ['1 +', /表达式不完整/],
        ['', /不能为空|长度不能小于 1/],
        [`1+${'1+'.repeat(120)}1`, /长度不能大于 200|表达式过长/]
    ];
    for (const [expression, pattern] of cases) {
        const result = await kernel.invoke('utility.calculate', {expression});
        assertError(result, ERROR_CODES.INPUT_INVALID, pattern);
    }
});

/* ── 9. 权限与系统提示 ────────────────────────────────────────── */

test('utility.* 在所有权限模式下无需绑定 Scratch 项目即可使用', async () => {
    const utilityRead = {id: 'utility.getTime', domain: 'utility', risk: 'read'};
    const utilityWrite = {id: 'utility.counter', domain: 'utility', risk: 'write'};
    for (const mode of ['read-only', 'workspace-write', 'full']) {
        const policy = createPermissionPolicy({mode, workspaceProject: {id: 'w1'}});
        assert.equal(evaluatePermission(policy, utilityRead).allowed, true, `${mode} read`);
        assert.equal(evaluatePermission(policy, utilityWrite).allowed, true, `${mode} write`);
    }

    const kernel = createKernel();
    kernel.setPolicyResolver(() => createPermissionPolicy({mode: 'read-only', workspaceProject: {id: 'w1'}}));
    const session = kernel.createSession({id: 's-util-readonly'});
    const names = kernel.listTools({sessionId: session.id}).map(tool => tool.name);
    assert.ok(names.includes('utility__getTime'));
    assert.ok(names.includes('utility__counter'));
    assert.ok(!names.includes('project__getOverview'), '受限模式未绑定项目时项目工具应被过滤');

    const counter = await kernel.invoke('utility.counter', {action: 'increment', name: '只读模式下也能用'}, {sessionId: session.id});
    assert.equal(counter.ok, true);
    assert.equal(counter.data.value, 1);

    const project = await kernel.invoke('project.getOverview', {}, {sessionId: session.id});
    assertError(project, ERROR_CODES.PERMISSION_DENIED, /需要先为该 Agent 项目绑定/);
});

test('系统提示：存在 utility__ 工具时注入基础工具说明，否则不注入', () => {
    const withUtility = buildSystemPrompt({tools: [{name: 'utility__getTime'}, {name: 'utility__getWeather'}]});
    assert.match(withUtility, /## 基础工具（utility\.\*，不依赖编辑器项目）/);
    assert.match(withUtility, /utility\.getWeather/);
    assert.match(withUtility, /不要凭记忆编造/);
    assert.match(withUtility, /- utility__getTime/);

    const withoutUtility = buildSystemPrompt({tools: [{name: 'project__getOverview'}]});
    assert.doesNotMatch(withoutUtility, /## 基础工具/);
});
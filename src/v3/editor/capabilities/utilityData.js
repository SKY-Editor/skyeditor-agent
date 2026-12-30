/**
 * 基础工具（utility.*）静态数据与查找表（R34）
 * ---------------------------------------------------------------------------
 * 全部为本地常量：城市/时区别名、单位换算因子、货币别名、WMO 天气代码。
 * 网络查询只负责补齐实时数据（地区坐标、天气、汇率），不把密钥或宿主状态放在这里。
 */

/* ── 1. 城市 / 地区时区与地名别名 ─────────────────────────────── */

// [中文/别名..., 英文/其他别名..., IANA 时区, Open-Meteo 搜索名]
const PLACE_DEFINITIONS = [
    // 中国大陆
    [['北京', '北京市'], ['Beijing'], 'Asia/Shanghai', 'Beijing'],
    [['上海', '上海市'], ['Shanghai'], 'Asia/Shanghai', 'Shanghai'],
    [['广州', '广州市'], ['Guangzhou', 'Canton'], 'Asia/Shanghai', 'Guangzhou'],
    [['深圳', '深圳市'], ['Shenzhen'], 'Asia/Shanghai', 'Shenzhen'],
    [['杭州', '杭州市'], ['Hangzhou'], 'Asia/Shanghai', 'Hangzhou'],
    [['南京', '南京市'], ['Nanjing'], 'Asia/Shanghai', 'Nanjing'],
    [['苏州', '苏州市'], ['Suzhou'], 'Asia/Shanghai', 'Suzhou'],
    [['无锡', '无锡市'], ['Wuxi'], 'Asia/Shanghai', 'Wuxi'],
    [['常州', '常州市'], ['Changzhou'], 'Asia/Shanghai', 'Changzhou'],
    [['武汉', '武汉市'], ['Wuhan'], 'Asia/Shanghai', 'Wuhan'],
    [['成都', '成都市'], ['Chengdu'], 'Asia/Shanghai', 'Chengdu'],
    [['重庆', '重庆市'], ['Chongqing'], 'Asia/Shanghai', 'Chongqing'],
    [['西安', '西安市'], ['Xi\'an', 'Xian'], 'Asia/Shanghai', 'Xi\'an'],
    [['天津', '天津市'], ['Tianjin'], 'Asia/Shanghai', 'Tianjin'],
    [['青岛', '青岛市'], ['Qingdao'], 'Asia/Shanghai', 'Qingdao'],
    [['厦门', '厦门市'], ['Xiamen'], 'Asia/Shanghai', 'Xiamen'],
    [['长沙', '长沙市'], ['Changsha'], 'Asia/Shanghai', 'Changsha'],
    [['郑州', '郑州市'], ['Zhengzhou'], 'Asia/Shanghai', 'Zhengzhou'],
    [['济南', '济南市'], ['Jinan'], 'Asia/Shanghai', 'Jinan'],
    [['沈阳', '沈阳市'], ['Shenyang'], 'Asia/Shanghai', 'Shenyang'],
    [['大连', '大连市'], ['Dalian'], 'Asia/Shanghai', 'Dalian'],
    [['哈尔滨', '哈尔滨市'], ['Harbin'], 'Asia/Shanghai', 'Harbin'],
    [['长春', '长春市'], ['Changchun'], 'Asia/Shanghai', 'Changchun'],
    [['合肥', '合肥市'], ['Hefei'], 'Asia/Shanghai', 'Hefei'],
    [['福州', '福州市'], ['Fuzhou'], 'Asia/Shanghai', 'Fuzhou'],
    [['昆明', '昆明市'], ['Kunming'], 'Asia/Shanghai', 'Kunming'],
    [['贵阳', '贵阳市'], ['Guiyang'], 'Asia/Shanghai', 'Guiyang'],
    [['南宁', '南宁市'], ['Nanning'], 'Asia/Shanghai', 'Nanning'],
    [['海口', '海口市'], ['Haikou'], 'Asia/Shanghai', 'Haikou'],
    [['太原', '太原市'], ['Taiyuan'], 'Asia/Shanghai', 'Taiyuan'],
    [['石家庄', '石家庄市'], ['Shijiazhuang'], 'Asia/Shanghai', 'Shijiazhuang'],
    [['南昌', '南昌市'], ['Nanchang'], 'Asia/Shanghai', 'Nanchang'],
    [['兰州', '兰州市'], ['Lanzhou'], 'Asia/Shanghai', 'Lanzhou'],
    [['乌鲁木齐', '乌鲁木齐市'], ['Urumqi', 'Ürümqi'], 'Asia/Shanghai', 'Urumqi'],
    [['呼和浩特', '呼和浩特市'], ['Hohhot'], 'Asia/Shanghai', 'Hohhot'],
    [['银川', '银川市'], ['Yinchuan'], 'Asia/Shanghai', 'Yinchuan'],
    [['西宁', '西宁市'], ['Xining'], 'Asia/Shanghai', 'Xining'],
    [['拉萨', '拉萨市'], ['Lhasa'], 'Asia/Shanghai', 'Lhasa'],
    [['香港', '香港特别行政区'], ['Hong Kong'], 'Asia/Hong_Kong', 'Hong Kong'],
    [['澳门', '澳门特别行政区'], ['Macau', 'Macao'], 'Asia/Macau', 'Macau'],
    [['台北', '台北市'], ['Taipei'], 'Asia/Taipei', 'Taipei'],
    [['高雄', '高雄市'], ['Kaohsiung'], 'Asia/Taipei', 'Kaohsiung'],

    // 亚洲其他地区
    [['东京', '東京都'], ['Tokyo'], 'Asia/Tokyo', 'Tokyo'],
    [['大阪', '大阪市'], ['Osaka'], 'Asia/Tokyo', 'Osaka'],
    [['京都', '京都市'], ['Kyoto'], 'Asia/Tokyo', 'Kyoto'],
    [['首尔', '汉城'], ['Seoul'], 'Asia/Seoul', 'Seoul'],
    [['釜山'], ['Busan'], 'Asia/Seoul', 'Busan'],
    [['新加坡'], ['Singapore'], 'Asia/Singapore', 'Singapore'],
    [['曼谷'], ['Bangkok'], 'Asia/Bangkok', 'Bangkok'],
    [['吉隆坡'], ['Kuala Lumpur'], 'Asia/Kuala_Lumpur', 'Kuala Lumpur'],
    [['雅加达'], ['Jakarta'], 'Asia/Jakarta', 'Jakarta'],
    [['马尼拉'], ['Manila'], 'Asia/Manila', 'Manila'],
    [['河内'], ['Hanoi'], 'Asia/Ho_Chi_Minh', 'Hanoi'],
    [['胡志明市'], ['Ho Chi Minh City', 'Saigon'], 'Asia/Ho_Chi_Minh', 'Ho Chi Minh City'],
    [['新德里'], ['New Delhi'], 'Asia/Kolkata', 'New Delhi'],
    [['孟买'], ['Mumbai', 'Bombay'], 'Asia/Kolkata', 'Mumbai'],
    [['迪拜'], ['Dubai'], 'Asia/Dubai', 'Dubai'],
    [['伊斯坦布尔'], ['Istanbul'], 'Europe/Istanbul', 'Istanbul'],
    [['利雅得'], ['Riyadh'], 'Asia/Riyadh', 'Riyadh'],

    // 欧洲
    [['伦敦'], ['London'], 'Europe/London', 'London'],
    [['巴黎'], ['Paris'], 'Europe/Paris', 'Paris'],
    [['柏林'], ['Berlin'], 'Europe/Berlin', 'Berlin'],
    [['慕尼黑'], ['Munich', 'München'], 'Europe/Berlin', 'Munich'],
    [['罗马'], ['Rome'], 'Europe/Rome', 'Rome'],
    [['米兰'], ['Milan', 'Milano'], 'Europe/Rome', 'Milan'],
    [['马德里'], ['Madrid'], 'Europe/Madrid', 'Madrid'],
    [['巴塞罗那'], ['Barcelona'], 'Europe/Madrid', 'Barcelona'],
    [['阿姆斯特丹'], ['Amsterdam'], 'Europe/Amsterdam', 'Amsterdam'],
    [['维也纳'], ['Vienna'], 'Europe/Vienna', 'Vienna'],
    [['苏黎世'], ['Zurich', 'Zürich'], 'Europe/Zurich', 'Zurich'],
    [['斯德哥尔摩'], ['Stockholm'], 'Europe/Stockholm', 'Stockholm'],
    [['莫斯科'], ['Moscow'], 'Europe/Moscow', 'Moscow'],
    [['雅典'], ['Athens'], 'Europe/Athens', 'Athens'],
    [['里斯本'], ['Lisbon'], 'Europe/Lisbon', 'Lisbon'],

    // 美洲
    [['纽约'], ['New York'], 'America/New_York', 'New York'],
    [['华盛顿'], ['Washington'], 'America/New_York', 'Washington'],
    [['波士顿'], ['Boston'], 'America/New_York', 'Boston'],
    [['芝加哥'], ['Chicago'], 'America/Chicago', 'Chicago'],
    [['休斯顿'], ['Houston'], 'America/Chicago', 'Houston'],
    [['洛杉矶'], ['Los Angeles'], 'America/Los_Angeles', 'Los Angeles'],
    [['旧金山'], ['San Francisco'], 'America/Los_Angeles', 'San Francisco'],
    [['西雅图'], ['Seattle'], 'America/Los_Angeles', 'Seattle'],
    [['温哥华'], ['Vancouver'], 'America/Vancouver', 'Vancouver'],
    [['多伦多'], ['Toronto'], 'America/Toronto', 'Toronto'],
    [['蒙特利尔'], ['Montreal'], 'America/Toronto', 'Montreal'],
    [['墨西哥城'], ['Mexico City'], 'America/Mexico_City', 'Mexico City'],
    [['圣保罗'], ['Sao Paulo'], 'America/Sao_Paulo', 'Sao Paulo'],
    [['布宜诺斯艾利斯'], ['Buenos Aires'], 'America/Argentina/Buenos_Aires', 'Buenos Aires'],

    // 大洋洲 / 非洲
    [['悉尼'], ['Sydney'], 'Australia/Sydney', 'Sydney'],
    [['墨尔本'], ['Melbourne'], 'Australia/Melbourne', 'Melbourne'],
    [['布里斯班'], ['Brisbane'], 'Australia/Brisbane', 'Brisbane'],
    [['珀斯'], ['Perth'], 'Australia/Perth', 'Perth'],
    [['奥克兰'], ['Auckland'], 'Pacific/Auckland', 'Auckland'],
    [['开罗'], ['Cairo'], 'Africa/Cairo', 'Cairo'],
    [['约翰内斯堡'], ['Johannesburg'], 'Africa/Johannesburg', 'Johannesburg'],
    [['内罗毕'], ['Nairobi'], 'Africa/Nairobi', 'Nairobi']
];

// 省级 / 国家级别名，只用于离线时区判断（避免美国、俄罗斯等多时区国家被错误归为单一时区）
const REGION_TIMEZONE_DEFINITIONS = [
    [['中国', '中国标准时间'], 'Asia/Shanghai'],
    [['江苏', '江苏省', '浙江', '浙江省', '安徽', '安徽省', '福建', '福建省', '江西', '江西省', '山东', '山东省',
        '河南', '河南省', '河北', '河北省', '山西', '山西省', '陕西', '陕西省', '湖南', '湖南省', '湖北', '湖北省',
        '广东', '广东省', '广西', '广西壮族自治区', '海南', '海南省', '四川', '四川省', '贵州', '贵州省',
        '云南', '云南省', '西藏', '西藏自治区', '甘肃', '甘肃省', '青海', '青海省', '宁夏', '宁夏回族自治区',
        '新疆', '新疆维吾尔自治区', '内蒙古', '内蒙古自治区', '辽宁', '辽宁省', '吉林', '吉林省',
        '黑龙江', '黑龙江省'], 'Asia/Shanghai'],
    [['台湾', '台湾省'], 'Asia/Taipei'],
    [['日本'], 'Asia/Tokyo'],
    [['韩国', '南韩'], 'Asia/Seoul'],
    [['泰国'], 'Asia/Bangkok'],
    [['马来西亚'], 'Asia/Kuala_Lumpur'],
    [['印度尼西亚', '印尼'], 'Asia/Jakarta'],
    [['菲律宾'], 'Asia/Manila'],
    [['越南'], 'Asia/Ho_Chi_Minh'],
    [['印度'], 'Asia/Kolkata'],
    [['阿联酋', '阿拉伯联合酋长国'], 'Asia/Dubai'],
    [['沙特阿拉伯', '沙特'], 'Asia/Riyadh'],
    [['土耳其'], 'Europe/Istanbul'],
    [['英国', '大不列颠'], 'Europe/London'],
    [['法国'], 'Europe/Paris'],
    [['德国'], 'Europe/Berlin'],
    [['意大利'], 'Europe/Rome'],
    [['西班牙'], 'Europe/Madrid'],
    [['荷兰'], 'Europe/Amsterdam'],
    [['奥地利'], 'Europe/Vienna'],
    [['瑞士'], 'Europe/Zurich'],
    [['瑞典'], 'Europe/Stockholm'],
    [['希腊'], 'Europe/Athens'],
    [['葡萄牙'], 'Europe/Lisbon'],
    [['埃及'], 'Africa/Cairo'],
    [['南非'], 'Africa/Johannesburg'],
    [['新西兰'], 'Pacific/Auckland']
];

export const normalizePlaceKey = value => String(value == null ? '' : value)
    .trim()
    .toLowerCase()
    .replace(/[\s·・_\-]+/g, '');

const PLACE_LOOKUP = new Map();
const CHINESE_PLACE_KEYS = [];

const registerPlace = (key, entry) => {
    const normalized = normalizePlaceKey(key);
    if (!normalized) return;
    if (!PLACE_LOOKUP.has(normalized)) PLACE_LOOKUP.set(normalized, entry);
    if (/[\u4e00-\u9fff]/.test(normalized) && normalized.length >= 2) {
        CHINESE_PLACE_KEYS.push(normalized);
    }
};

PLACE_DEFINITIONS.forEach(([chineseKeys, englishKeys, timezone, search]) => {
    const entry = {timezone, search: search || ''};
    chineseKeys.forEach(key => registerPlace(key, entry));
    englishKeys.forEach(key => registerPlace(key, entry));
});
REGION_TIMEZONE_DEFINITIONS.forEach(([keys, timezone]) => {
    keys.forEach(key => registerPlace(key, {timezone, search: ''}));
});
CHINESE_PLACE_KEYS.sort((a, b) => b.length - a.length);

const PLACE_SUFFIXES = /(特别行政区|维吾尔自治区|壮族自治区|回族自治区|自治区|自治州|地区|省|市|县|区)$/u;

/**
 * 把用户输入的地区名解析为离线时区/地名别名。
 * 支持「常州市」「中国江苏省常州市」等常见写法；无法离线判断时返回 null，
 * 由调用方再走在线地理编码。
 * @param {string} region
 * @returns {{timezone: string, search: string, key: string}|null}
 */
export const findPlace = region => {
    const raw = String(region == null ? '' : region).trim();
    if (!raw) return null;
    const candidates = [];
    const push = value => {
        const normalized = normalizePlaceKey(value);
        if (normalized && !candidates.includes(normalized)) candidates.push(normalized);
    };
    push(raw);
    if (/^中国/.test(raw)) push(raw.replace(/^中国/, ''));
    let stripped = raw;
    for (let i = 0; i < 2; i += 1) {
        const next = stripped.replace(PLACE_SUFFIXES, '').trim();
        if (!next || next === stripped) break;
        stripped = next;
        push(stripped);
        if (/^中国/.test(stripped)) push(stripped.replace(/^中国/, ''));
    }
    for (const candidate of candidates) {
        if (PLACE_LOOKUP.has(candidate)) {
            return {...PLACE_LOOKUP.get(candidate), key: candidate};
        }
    }
    // “江苏省常州市” 去掉“市”后仍带省名：只在末尾匹配中文地名，且要求至少 2 个字
    for (const candidate of candidates) {
        if (!/[\u4e00-\u9fff]/.test(candidate)) continue;
        const matched = CHINESE_PLACE_KEYS.find(key => key.length >= 2 && candidate.endsWith(key));
        if (matched) return {...PLACE_LOOKUP.get(matched), key: matched};
    }
    return null;
};

/**
 * 生成地理编码候选查询词：已知中文城市先用英文别名，避免 Open-Meteo 对部分中文名无结果。
 * @param {string} query
 * @returns {string[]}
 */
export const getGeocodeCandidates = query => {
    const raw = String(query == null ? '' : query).trim().replace(/\s+/g, ' ');
    if (!raw) return [];
    const place = findPlace(raw);
    const suffixStripped = raw.replace(PLACE_SUFFIXES, '').trim();
    const candidates = [];
    const seen = new Set();
    const push = value => {
        const text = String(value || '').trim();
        const key = text.toLowerCase();
        if (!text || seen.has(key)) return;
        seen.add(key);
        candidates.push(text);
    };
    if (place && place.search) push(place.search);
    if (suffixStripped && suffixStripped !== raw) push(suffixStripped);
    push(raw);
    if (place && place.search) push(place.search);
    return candidates;
};

/* ── 2. 单位换算表 ────────────────────────────────────────────── */

/**
 * 每个分类的 factor 都是「1 个该单位 = factor 个基准单位」。
 * 温度使用仿射公式（°C / °F / K），不套用 factor。
 */
export const UNIT_DEFINITIONS = Object.freeze({
    length: {
        label: '长度',
        base: 'm',
        units: {
            mm: {factor: 0.001, aliases: ['mm', '毫米', '公厘']},
            cm: {factor: 0.01, aliases: ['cm', '厘米', '公分']},
            m: {factor: 1, aliases: ['m', '米', '公尺']},
            km: {factor: 1000, aliases: ['km', '千米', '公里']},
            in: {factor: 0.0254, aliases: ['in', 'inch', 'inches', '英寸', '吋']},
            ft: {factor: 0.3048, aliases: ['ft', 'foot', 'feet', '英尺', '呎']},
            yd: {factor: 0.9144, aliases: ['yd', 'yard', 'yards', '码']},
            mi: {factor: 1609.344, aliases: ['mi', 'mile', 'miles', '英里']},
            nmi: {factor: 1852, aliases: ['nmi', '海里', '浬']},
            li: {factor: 500, aliases: ['li', '里', '华里', '市里']},
            chi: {factor: 1 / 3, aliases: ['chi', '尺', '市尺', '华尺']},
            cun: {factor: 1 / 30, aliases: ['cun', '寸', '市寸']}
        }
    },
    mass: {
        label: '质量',
        base: 'kg',
        units: {
            mg: {factor: 0.000001, aliases: ['mg', '毫克']},
            g: {factor: 0.001, aliases: ['g', '克']},
            kg: {factor: 1, aliases: ['kg', '千克', '公斤']},
            t: {factor: 1000, aliases: ['t', 'tonne', 'ton', '吨', '公吨']},
            lb: {factor: 0.45359237, aliases: ['lb', 'lbs', 'pound', 'pounds', '磅']},
            oz: {factor: 0.028349523125, aliases: ['oz', 'ounce', 'ounces', '盎司']},
            jin: {factor: 0.5, aliases: ['jin', '斤', '市斤']},
            liang: {factor: 0.05, aliases: ['liang', '两', '市两']}
        }
    },
    temperature: {
        label: '温度',
        base: '°C',
        affine: true,
        units: {
            '°C': {aliases: ['c', '°c', '℃', 'celsius', '摄氏', '摄氏度']},
            '°F': {aliases: ['f', '°f', '℉', 'fahrenheit', '华氏', '华氏度']},
            K: {aliases: ['k', 'kelvin', '开尔文', '开']}
        }
    },
    area: {
        label: '面积',
        base: 'm²',
        units: {
            mm2: {factor: 0.000001, aliases: ['mm2', 'mm²', '平方毫米']},
            cm2: {factor: 0.0001, aliases: ['cm2', 'cm²', '平方厘米']},
            m2: {factor: 1, aliases: ['m2', 'm²', '㎡', '平方米', '平米', '平方公尺']},
            km2: {factor: 1000000, aliases: ['km2', 'km²', '平方公里', '平方千米']},
            ha: {factor: 10000, aliases: ['ha', '公顷']},
            mu: {factor: 666.6666666667, aliases: ['mu', '亩', '市亩']},
            acre: {factor: 4046.8564224, aliases: ['acre', 'acres', '英亩']},
            ft2: {factor: 0.09290304, aliases: ['ft2', 'ft²', '平方英尺']},
            in2: {factor: 0.00064516, aliases: ['in2', 'in²', '平方英寸']},
            mi2: {factor: 2589988.110336, aliases: ['mi2', 'mi²', '平方英里']}
        }
    },
    volume: {
        label: '体积/容积',
        base: 'L',
        units: {
            ml: {factor: 0.001, aliases: ['ml', '毫升']},
            l: {factor: 1, aliases: ['l', 'liter', 'litre', '升', '公升']},
            m3: {factor: 1000, aliases: ['m3', 'm³', '立方米']},
            cm3: {factor: 0.001, aliases: ['cm3', 'cm³', '立方厘米', 'cc']},
            gal: {factor: 3.785411784, aliases: ['gal', 'gallon', 'gallons', '加仑', '美制加仑']},
            qt: {factor: 0.946352946, aliases: ['qt', 'quart', 'quarts', '夸脱']},
            cup: {factor: 0.2365882365, aliases: ['cup', 'cups', '杯']},
            floz: {factor: 0.0295735295625, aliases: ['floz', 'fl_oz', 'fl oz', '液量盎司']},
            tbsp: {factor: 0.01478676478125, aliases: ['tbsp', '汤匙', '大勺']},
            tsp: {factor: 0.00492892159375, aliases: ['tsp', '茶匙', '小勺']}
        }
    },
    time: {
        label: '时间',
        base: 's',
        units: {
            ms: {factor: 0.001, aliases: ['ms', '毫秒']},
            s: {factor: 1, aliases: ['s', 'sec', 'second', 'seconds', '秒']},
            min: {factor: 60, aliases: ['min', 'minute', 'minutes', '分钟', '分']},
            h: {factor: 3600, aliases: ['h', 'hr', 'hour', 'hours', '小时']},
            day: {factor: 86400, aliases: ['day', 'days', 'd', '天', '日']},
            week: {factor: 604800, aliases: ['week', 'weeks', '周', '星期']}
        }
    },
    speed: {
        label: '速度',
        base: 'm/s',
        units: {
            mps: {factor: 1, aliases: ['m/s', 'mps', '米每秒', '米/秒']},
            kmh: {factor: 1 / 3.6, aliases: ['km/h', 'kmh', 'kph', '公里每小时', '千米每小时', '公里/小时', '千米/小时']},
            mph: {factor: 0.44704, aliases: ['mph', 'mi/h', '英里每小时', '英里/小时']},
            knot: {factor: 1852 / 3600, aliases: ['kn', 'knot', 'knots', '节', '海里每小时']}
        }
    },
    data: {
        label: '数据存储',
        base: 'B',
        note: '数据存储单位按 1024 进制换算（1 KB = 1024 B）',
        units: {
            B: {factor: 1, aliases: ['b', 'byte', 'bytes', '字节']},
            KB: {factor: 1024, aliases: ['kb', 'kib', 'kilobyte', '千字节']},
            MB: {factor: 1024 ** 2, aliases: ['mb', 'mib', 'megabyte', '兆字节']},
            GB: {factor: 1024 ** 3, aliases: ['gb', 'gib', 'gigabyte', '吉字节']},
            TB: {factor: 1024 ** 4, aliases: ['tb', 'tib', 'terabyte', '太字节']},
            PB: {factor: 1024 ** 5, aliases: ['pb', 'pib', 'petabyte', '拍字节']}
        }
    },
    pressure: {
        label: '压强',
        base: 'Pa',
        units: {
            pa: {factor: 1, aliases: ['pa', 'pascal', '帕', '帕斯卡']},
            kpa: {factor: 1000, aliases: ['kpa', '千帕']},
            mpa: {factor: 1000000, aliases: ['mpa', '兆帕']},
            bar: {factor: 100000, aliases: ['bar', '巴']},
            atm: {factor: 101325, aliases: ['atm', '标准大气压', '大气压']},
            psi: {factor: 6894.757293168, aliases: ['psi', '磅每平方英寸']},
            mmhg: {factor: 133.322387415, aliases: ['mmhg', '毫米汞柱', '毫米水银柱']},
            torr: {factor: 133.322368421, aliases: ['torr', '托']}
        }
    },
    energy: {
        label: '能量',
        base: 'J',
        units: {
            j: {factor: 1, aliases: ['j', 'joule', '焦', '焦耳']},
            kj: {factor: 1000, aliases: ['kj', '千焦', '千焦耳']},
            cal: {factor: 4.184, aliases: ['cal', 'calorie', '卡', '卡路里']},
            kcal: {factor: 4184, aliases: ['kcal', '千卡', '大卡']},
            wh: {factor: 3600, aliases: ['wh', '瓦时']},
            kwh: {factor: 3600000, aliases: ['kwh', '千瓦时', '度电']},
            btu: {factor: 1055.05585262, aliases: ['btu', '英热单位']}
        }
    },
    angle: {
        label: '角度',
        base: 'rad',
        units: {
            rad: {factor: 1, aliases: ['rad', 'radian', '弧度']},
            deg: {factor: Math.PI / 180, aliases: ['deg', 'degree', 'degrees', '°', '度']},
            grad: {factor: Math.PI / 200, aliases: ['grad', 'gon', '百分度']}
        }
    }
});

export const normalizeUnitToken = value => String(value == null ? '' : value)
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '');

const UNIT_LOOKUP = new Map();
Object.entries(UNIT_DEFINITIONS).forEach(([category, definition]) => {
    Object.entries(definition.units).forEach(([unitKey, unitDef]) => {
        const aliases = [unitKey, ...(unitDef.aliases || [])];
        aliases.forEach(alias => {
            const token = normalizeUnitToken(alias);
            if (!token) return;
            if (!UNIT_LOOKUP.has(token)) {
                UNIT_LOOKUP.set(token, {category, unit: unitKey});
            }
        });
    });
});

/**
 * 解析单位名称；支持中文、英文别名与常见符号（不区分大小写）。
 * @param {string} token
 * @returns {{category: string, unit: string, label: string}|null}
 */
export const resolveUnit = token => {
    const key = normalizeUnitToken(token);
    if (!key) return null;
    const found = UNIT_LOOKUP.get(key);
    if (!found) return null;
    return {
        category: found.category,
        unit: found.unit,
        label: UNIT_DEFINITIONS[found.category].label
    };
};

export const listUnitCategorySummary = () => Object.entries(UNIT_DEFINITIONS)
    .map(([category, def]) => `${category}（${def.label}）`)
    .join('、');

/* ── 3. 货币别名 ──────────────────────────────────────────────── */

export const CURRENCY_ALIASES = Object.freeze({
    人民币: 'CNY',
    人民币元: 'CNY',
    元: 'CNY',
    美元: 'USD',
    美金: 'USD',
    欧元: 'EUR',
    日元: 'JPY',
    日圆: 'JPY',
    英镑: 'GBP',
    港币: 'HKD',
    港元: 'HKD',
    新台币: 'TWD',
    台币: 'TWD',
    韩元: 'KRW',
    韩币: 'KRW',
    澳元: 'AUD',
    澳大利亚元: 'AUD',
    加元: 'CAD',
    加拿大元: 'CAD',
    新加坡元: 'SGD',
    新币: 'SGD',
    瑞士法郎: 'CHF',
    瑞郎: 'CHF',
    卢布: 'RUB',
    俄罗斯卢布: 'RUB',
    泰铢: 'THB',
    林吉特: 'MYR',
    马来西亚林吉特: 'MYR',
    卢比: 'INR',
    印度卢比: 'INR',
    雷亚尔: 'BRL',
    巴西雷亚尔: 'BRL',
    印尼盾: 'IDR',
    印尼卢比: 'IDR',
    越南盾: 'VND',
    菲律宾比索: 'PHP',
    墨西哥比索: 'MXN',
    土耳其里拉: 'TRY',
    里拉: 'TRY',
    沙特里亚尔: 'SAR',
    瑞典克朗: 'SEK',
    挪威克朗: 'NOK',
    丹麦克朗: 'DKK',
    新西兰元: 'NZD',
    纽元: 'NZD',
    南非兰特: 'ZAR'
});

export const CURRENCY_SYMBOLS = Object.freeze({
    CNY: '¥', USD: '$', EUR: '€', JPY: '¥', GBP: '£', HKD: 'HK$', TWD: 'NT$', KRW: '₩',
    AUD: 'A$', CAD: 'C$', SGD: 'S$', CHF: 'CHF', THB: '฿', INR: '₹'
});

/* ── 4. WMO 天气代码与风向 ───────────────────────────────────── */

export const WMO_WEATHER_LABELS = Object.freeze({
    0: '晴',
    1: '晴间多云',
    2: '多云',
    3: '阴',
    45: '雾',
    48: '雾凇',
    51: '小毛毛雨',
    53: '中毛毛雨',
    55: '大毛毛雨',
    56: '冻毛毛雨（小）',
    57: '冻毛毛雨（大）',
    61: '小雨',
    63: '中雨',
    65: '大雨',
    66: '冻雨（小）',
    67: '冻雨（大）',
    71: '小雪',
    73: '中雪',
    75: '大雪',
    77: '米雪',
    80: '小阵雨',
    81: '中阵雨',
    82: '大阵雨',
    85: '小阵雪',
    86: '大阵雪',
    95: '雷阵雨',
    96: '雷阵雨伴小冰雹',
    99: '雷阵雨伴大冰雹'
});

export const weatherLabel = code => {
    const numeric = Number(code);
    if (!Number.isFinite(numeric)) return `未知天气（代码 ${code}）`;
    return WMO_WEATHER_LABELS[numeric] || `未知天气（代码 ${numeric}）`;
};

const WIND_DIRECTIONS = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];

export const windDirectionLabel = degrees => {
    const numeric = Number(degrees);
    if (!Number.isFinite(numeric)) return '';
    const normalized = ((numeric % 360) + 360) % 360;
    return WIND_DIRECTIONS[Math.round(normalized / 45) % 8];
};
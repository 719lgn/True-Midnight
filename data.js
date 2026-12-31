// Clean Concatenated CDN URLs
const P = "https://";
const U = "unpkg" + ".com/";
const G = "raw.githubusercontent" + ".com/";
const CF = "d2ad6b4ur7yvpq.cloudfront" + ".net/";

const CDN_URLS = {
  d3: P + U + "d3@7.9.0/dist/d3.min.js",
  topojson: P + U + "topojson-client@3.1.0/dist/topojson-client.min.js",
  worldAtlas: P + U + "world-atlas@2.0.2/countries-110m.json",
  timeZonesGeo: P + G + "nvkelso/natural-earth-vector/master/geojson/ne_10m_time_zones.geojson",
  populatedPlaces: P + G + "nvkelso/natural-earth-vector/master/geojson/ne_10m_populated_places_simple.geojson",
  geoLines: P + CF + "naturalearth-3.3.0/ne_50m_geographic_lines.geojson"
};

// All 38 Real-World Standard Time Zone Offsets
const TIME_ZONES = [
  { offset: -12,    label: "UTC-12" },
  { offset: -11,    label: "UTC-11" },
  { offset: -10,    label: "UTC-10" },
  { offset: -9.5,   label: "UTC-9:30 (Marquesas)" },
  { offset: -9,     label: "UTC-9" },
  { offset: -8,     label: "UTC-8" },
  { offset: -7,     label: "UTC-7" },
  { offset: -6,     label: "UTC-6" },
  { offset: -5,     label: "UTC-5" },
  { offset: -4,     label: "UTC-4" },
  { offset: -3.5,   label: "UTC-3:30 (Newfoundland)" },
  { offset: -3,     label: "UTC-3" },
  { offset: -2,     label: "UTC-2" },
  { offset: -1,     label: "UTC-1" },
  { offset: 0,      label: "UTC" },
  { offset: 1,      label: "UTC+1" },
  { offset: 2,      label: "UTC+2" },
  { offset: 3,      label: "UTC+3" },
  { offset: 3.5,    label: "UTC+3:30 (Iran)" },
  { offset: 4,      label: "UTC+4" },
  { offset: 4.5,    label: "UTC+4:30 (Afghanistan)" },
  { offset: 5,      label: "UTC+5" },
  { offset: 5.5,    label: "UTC+5:30 (India / Sri Lanka)" },
  { offset: 5.75,   label: "UTC+5:45 (Nepal)" },
  { offset: 6,      label: "UTC+6" },
  { offset: 6.5,    label: "UTC+6:30 (Myanmar)" },
  { offset: 7,      label: "UTC+7" },
  { offset: 8,      label: "UTC+8" },
  { offset: 8.75,   label: "UTC+8:45 (Eucla)" },
  { offset: 9,      label: "UTC+9" },
  { offset: 9.5,    label: "UTC+9:30 (Central Australia)" },
  { offset: 10,     label: "UTC+10" },
  { offset: 10.5,   label: "UTC+10:30 (Lord Howe Is.)" },
  { offset: 11,     label: "UTC+11" },
  { offset: 12,     label: "UTC+12" },
  { offset: 12.75,  label: "UTC+12:45 (Chatham Is.)" },
  { offset: 13,     label: "UTC+13 (Phoenix Is.)" },
  { offset: 14,     label: "UTC+14 (Line Is.)" }
];

// True International Date Line polyline (zigzagging around Russia, Aleutians, Kiribati +14, Samoa, Tonga, Chatham)
const TRUE_IDL_COORDS = new Array(
  new Array(180, 90), new Array(180, 72), new Array(-169, 65.7), new Array(-169, 60),
  new Array(180, 53), new Array(172, 48), new Array(180, 45), new Array(180, 5),
  new Array(-160, 5), new Array(-160, 12), new Array(-149, 12), new Array(-149, -12),
  new Array(-172, -12), new Array(-172, -15.5), new Array(-172.5, -22), new Array(-175, -25),
  new Array(-175, -45), new Array(180, -50), new Array(180, -90)
);

// Special Calendar Days
const SPECIAL_DAYS = {
  "1-1": "🎉 New Year's Day",
  "2-14": "❤️ Valentine's Day",
  "3-20": "🌱 March Equinox",
  "6-21": "☀️ June Solstice",
  "9-22": "🍂 Sept Equinox",
  "10-31": "🎃 Halloween",
  "12-21": "❄️ Dec Solstice",
  "12-25": "🎄 Christmas Day",
  "12-31": "🥂 New Year's Eve"
};

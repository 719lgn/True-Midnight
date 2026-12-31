const Astronomy = {
  getSunPosition(date) {
    const startOfYear = new Date(Date.UTC(date.getUTCFullYear(), 0, 0));
    const dayOfYear = (date - startOfYear) / (1000 * 60 * 60 * 24);
    const declination = 23.44 * Math.sin(((2 * Math.PI) / 365.24) * (dayOfYear - 81));

    const utcHours = date.getUTCHours() + date.getUTCMinutes() / 60 + date.getUTCSeconds() / 3600;
    let noonLon = (12 - utcHours) * 15;
    while (noonLon > 180) noonLon -= 360;
    while (noonLon < -180) noonLon += 360;

    let midnightLon = noonLon + 180;
    if (midnightLon > 180) midnightLon -= 360;

    return { declination, noonLon, midnightLon };
  },

  // Builds a spherical GeoJSON Circle representing the Night Hemisphere (90° radius around anti-solar point)
  getNightGeoJSON(sun, radius = 90) {
    const antiSolarLon = sun.midnightLon;
    const antiSolarLat = -sun.declination;
    return d3.geoCircle()
      .center([antiSolarLon, antiSolarLat])
      .radius(radius)
      .precision(1.5)();
  },

  getSpecialDay(date) {
    const key = `${date.getUTCMonth() + 1}-${date.getUTCDate()}`;
    return SPECIAL_DAYS[key] || null;
  }
};

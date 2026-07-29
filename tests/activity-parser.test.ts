import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Encoder, Profile, Utils } from "@garmin/fitsdk";

import { parseActivityFile } from "../api/_lib/activity-parser.ts";
import type { ActivityThresholds } from "../src/types/activity.ts";

const thresholds: ActivityThresholds = {
  hrMax: 209,
  ltHr: 192,
  ltPower: 299,
  vt1Hr: null,
};

describe("activity parser", () => {
  it("decodes FIT through Garmin's SDK and normalizes running cadence to total steps", () => {
    const summary = parseActivityFile("fit", syntheticFit(), thresholds);

    assert.equal(summary.schemaVersion, 1);
    assert.equal(summary.analyzerVersion, "activity-parser-v1");
    assert.equal(summary.sourceSha256.length, 64);
    assert.deepEqual(summary.thresholds, thresholds);
    assert.equal(summary.activityDate, "2026-07-25");
    assert.equal(summary.sport, "running");
    assert.equal(summary.durationSeconds, 60);
    assert.equal(summary.distanceMeters, 180);
    assert.deepEqual(summary.heartRate, { average: 155, maximum: 160 });
    assert.equal(summary.power.average, 220);
    assert.equal(summary.cadence.average, 175);
    assert.equal(summary.laps.length, 1);
    assert.equal(summary.sampleCount, 61);
    assert.equal(summary.analysis.recordedHeartRateSeconds, 60);
  });

  it("parses namespace-qualified GPX extensions and derives distance and zones", () => {
    const summary = parseActivityFile("gpx", encoded(gpxFixture), thresholds);

    assert.equal(summary.name, "Easy 5K");
    assert.equal(summary.activityDate, "2026-07-25");
    assert.equal(summary.sport, "running");
    assert.equal(summary.durationSeconds, 3);
    assert.ok(summary.distanceMeters > 30);
    assert.deepEqual(summary.heartRate, { average: 170, maximum: 190 });
    assert.deepEqual(summary.power, { average: 220, maximum: 240, normalized: null });
    assert.equal(summary.cadence.average, 174);
    assert.equal(summary.heartRateZones.recordedSeconds, 3);
    assert.equal(summary.samples.length, 4);
  });

  it("parses TCX laps, TPX speed/power, and Bangkok activity date", () => {
    const summary = parseActivityFile("tcx", encoded(tcxFixture), thresholds);

    assert.equal(summary.activityDate, "2026-07-25");
    assert.equal(summary.sport, "running");
    assert.equal(summary.durationSeconds, 120);
    assert.equal(summary.distanceMeters, 400);
    assert.equal(summary.averagePaceSecondsPerKm, 300);
    assert.deepEqual(summary.heartRate, { average: 155, maximum: 170 });
    assert.deepEqual(summary.power, { average: 225, maximum: 250, normalized: null });
    assert.equal(summary.cadence.average, 176);
    assert.equal(summary.laps.length, 1);
  });

  it("rejects XML declarations that could expand external entities", () => {
    const unsafe = `<?xml version="1.0"?><!DOCTYPE gpx [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><gpx><trk><name>&xxe;</name></trk></gpx>`;
    assert.throws(() => parseActivityFile("gpx", encoded(unsafe), thresholds), /declarations and entities are not allowed/);
  });

  it("rejects a file whose actual format does not match the claimed type", () => {
    assert.throws(() => parseActivityFile("tcx", encoded(gpxFixture), thresholds), /XML root is not|no activities/);
  });
});

function syntheticFit() {
  const start = new Date("2026-07-24T23:00:00.000Z");
  const startFit = Utils.convertDateToDateTime(start);
  const encoder = new Encoder();
  encoder.onMesg(Profile.MesgNum.FILE_ID, {
    type: "activity",
    manufacturer: "development",
    product: 1,
    serialNumber: 1234,
    timeCreated: startFit,
  });
  encoder.onMesg(Profile.MesgNum.EVENT, {
    timestamp: startFit,
    event: "timer",
    eventType: "start",
  });
  for (let second = 0; second <= 60; second += 1) {
    encoder.onMesg(Profile.MesgNum.RECORD, {
      timestamp: startFit + second,
      distance: second * 3,
      enhancedSpeed: 3,
      heartRate: 150 + second % 11,
      power: 220,
      cadence: 87,
      fractionalCadence: 0.5,
      enhancedAltitude: 10,
    });
  }
  const endFit = startFit + 60;
  encoder.onMesg(Profile.MesgNum.EVENT, {
    timestamp: endFit,
    event: "timer",
    eventType: "stop",
  });
  encoder.onMesg(Profile.MesgNum.LAP, {
    messageIndex: 0,
    timestamp: endFit,
    startTime: startFit,
    totalElapsedTime: 60,
    totalTimerTime: 60,
    totalDistance: 180,
    avgHeartRate: 155,
    maxHeartRate: 160,
    avgPower: 220,
    maxPower: 220,
    avgRunningCadence: 87,
    avgFractionalCadence: 0.5,
  });
  encoder.onMesg(Profile.MesgNum.SESSION, {
    messageIndex: 0,
    timestamp: endFit,
    startTime: startFit,
    totalElapsedTime: 60,
    totalTimerTime: 60,
    totalDistance: 180,
    sport: "running",
    subSport: "generic",
    firstLapIndex: 0,
    numLaps: 1,
    avgHeartRate: 155,
    maxHeartRate: 160,
    avgPower: 220,
    maxPower: 220,
    avgRunningCadence: 87,
    avgFractionalCadence: 0.5,
  });
  encoder.onMesg(Profile.MesgNum.ACTIVITY, {
    timestamp: endFit,
    numSessions: 1,
    totalTimerTime: 60,
  });
  return encoder.close();
}

function encoded(value: string) {
  return new TextEncoder().encode(value);
}

const gpxFixture = `<?xml version="1.0" encoding="UTF-8"?>
<gpx creator="TestWatch" version="1.1"
  xmlns="http://www.topografix.com/GPX/1/1"
  xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">
  <trk><name>Easy 5K</name><type>running</type><trkseg>
    <trkpt lat="13.0000" lon="100.0000"><ele>10</ele><time>2026-07-24T23:59:59Z</time><extensions><power>210</power><gpxtpx:TrackPointExtension><gpxtpx:hr>160</gpxtpx:hr><gpxtpx:cad>86</gpxtpx:cad></gpxtpx:TrackPointExtension></extensions></trkpt>
    <trkpt lat="13.0001" lon="100.0000"><ele>11</ele><time>2026-07-25T00:00:00Z</time><extensions><power>220</power><gpxtpx:TrackPointExtension><gpxtpx:hr>170</gpxtpx:hr><gpxtpx:cad>87</gpxtpx:cad></gpxtpx:TrackPointExtension></extensions></trkpt>
    <trkpt lat="13.0002" lon="100.0000"><ele>12</ele><time>2026-07-25T00:00:01Z</time><extensions><power>230</power><gpxtpx:TrackPointExtension><gpxtpx:hr>180</gpxtpx:hr><gpxtpx:cad>88</gpxtpx:cad></gpxtpx:TrackPointExtension></extensions></trkpt>
    <trkpt lat="13.0003" lon="100.0000"><ele>13</ele><time>2026-07-25T00:00:02Z</time><extensions><power>240</power><gpxtpx:TrackPointExtension><gpxtpx:hr>190</gpxtpx:hr><gpxtpx:cad>89</gpxtpx:cad></gpxtpx:TrackPointExtension></extensions></trkpt>
  </trkseg></trk>
</gpx>`;

const tcxFixture = `<?xml version="1.0" encoding="UTF-8"?>
<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"
  xmlns:ns3="http://www.garmin.com/xmlschemas/ActivityExtension/v2">
  <Activities><Activity Sport="Running">
    <Id>2026-07-25T00:00:00Z</Id>
    <Lap StartTime="2026-07-25T00:00:00Z">
      <TotalTimeSeconds>120</TotalTimeSeconds><DistanceMeters>400</DistanceMeters>
      <Calories>40</Calories><AverageHeartRateBpm><Value>155</Value></AverageHeartRateBpm>
      <MaximumHeartRateBpm><Value>170</Value></MaximumHeartRateBpm><Cadence>88</Cadence>
      <Track>
        <Trackpoint><Time>2026-07-25T00:00:00Z</Time><DistanceMeters>0</DistanceMeters><HeartRateBpm><Value>140</Value></HeartRateBpm><Cadence>87</Cadence><Extensions><ns3:TPX><ns3:Speed>3</ns3:Speed><ns3:Watts>200</ns3:Watts></ns3:TPX></Extensions></Trackpoint>
        <Trackpoint><Time>2026-07-25T00:01:00Z</Time><DistanceMeters>200</DistanceMeters><HeartRateBpm><Value>155</Value></HeartRateBpm><Cadence>88</Cadence><Extensions><ns3:TPX><ns3:Speed>3.3</ns3:Speed><ns3:Watts>225</ns3:Watts></ns3:TPX></Extensions></Trackpoint>
        <Trackpoint><Time>2026-07-25T00:02:00Z</Time><DistanceMeters>400</DistanceMeters><HeartRateBpm><Value>170</Value></HeartRateBpm><Cadence>89</Cadence><Extensions><ns3:TPX><ns3:Speed>3</ns3:Speed><ns3:Watts>250</ns3:Watts></ns3:TPX></Extensions></Trackpoint>
      </Track>
    </Lap>
    <Creator xsi:type="Device_t" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><Name>Forerunner</Name><UnitId>123</UnitId></Creator>
  </Activity></Activities>
</TrainingCenterDatabase>`;

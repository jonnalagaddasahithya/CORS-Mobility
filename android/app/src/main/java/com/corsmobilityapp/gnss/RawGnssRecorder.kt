package com.corsmobilityapp.gnss

import android.location.GnssMeasurement
import android.location.GnssMeasurementsEvent
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.os.SystemClock
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.WritableMap
import java.io.BufferedOutputStream
import java.io.BufferedWriter
import java.io.File
import java.io.FileOutputStream
import java.io.FileWriter
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Saves the phone's raw GNSS measurements in the Google "GnssLogger" text format (Raw + Fix rows),
 * plus the CORS RTCM 3 stream received at the same time in a .rtcm3 file next to it.
 *
 * Together they let the walk be post-processed on a laptop (RINEX + RTKLIB) against the CORS
 * corrections, to measure what accuracy this phone can actually reach before building a live
 * RTK engine into the app.
 *
 * Files: <app external files>/gnss_logs/gnss_log_<yyyyMMdd_HHmmss>.txt and .rtcm3
 * (adb pull /sdcard/Android/data/com.corsmobilityapp/files/gnss_logs/).
 * All calls happen on the main looper.
 */
class RawGnssRecorder private constructor(
  private val logFile: File,
  private val rtcmFile: File,
  private val writer: BufferedWriter,
) {
  private var rtcmOut: BufferedOutputStream? = null
  private val startedAt = System.currentTimeMillis()
  private var epochs = 0
  private var fixes = 0
  private var rtcmBytes = 0L
  private var measurements = 0L
  private var measurementsWithPhase = 0L
  private var lastEpochSignals = 0
  private var lastEpochWithPhase = 0
  private var lastFixAccuracy = -1.0
  private var closed = false

  fun writeEpoch(event: GnssMeasurementsEvent) {
    if (closed) return
    val c = event.clock
    val utc = System.currentTimeMillis()
    val clockPart = buildString {
      append(utc).append(',')
      append(c.timeNanos).append(',')
      append(if (c.hasLeapSecond()) c.leapSecond.toString() else "").append(',')
      append(if (c.hasTimeUncertaintyNanos()) c.timeUncertaintyNanos.toString() else "").append(',')
      append(if (c.hasFullBiasNanos()) c.fullBiasNanos.toString() else "").append(',')
      append(if (c.hasBiasNanos()) c.biasNanos.toString() else "").append(',')
      append(if (c.hasBiasUncertaintyNanos()) c.biasUncertaintyNanos.toString() else "").append(',')
      append(if (c.hasDriftNanosPerSecond()) c.driftNanosPerSecond.toString() else "").append(',')
      append(if (c.hasDriftUncertaintyNanosPerSecond()) c.driftUncertaintyNanosPerSecond.toString() else "").append(',')
      append(c.hardwareClockDiscontinuityCount)
    }
    var withPhase = 0
    for (m in event.measurements) {
      val phaseOk = m.accumulatedDeltaRangeState and GnssMeasurement.ADR_STATE_VALID != 0
      if (phaseOk) withPhase++
      writer.append("Raw,").append(clockPart).append(',')
      writer.append(m.svid.toString()).append(',')
      writer.append(m.timeOffsetNanos.toString()).append(',')
      writer.append(m.state.toString()).append(',')
      writer.append(m.receivedSvTimeNanos.toString()).append(',')
      writer.append(m.receivedSvTimeUncertaintyNanos.toString()).append(',')
      writer.append(m.cn0DbHz.toString()).append(',')
      writer.append(m.pseudorangeRateMetersPerSecond.toString()).append(',')
      writer.append(m.pseudorangeRateUncertaintyMetersPerSecond.toString()).append(',')
      writer.append(m.accumulatedDeltaRangeState.toString()).append(',')
      writer.append(m.accumulatedDeltaRangeMeters.toString()).append(',')
      writer.append(m.accumulatedDeltaRangeUncertaintyMeters.toString()).append(',')
      writer.append(if (m.hasCarrierFrequencyHz()) m.carrierFrequencyHz.toString() else "").append(',')
      writer.append(",,,") // CarrierCycles, CarrierPhase, CarrierPhaseUncertainty (deprecated)
      writer.append(m.multipathIndicator.toString()).append(',')
      writer.append(if (Build.VERSION.SDK_INT >= 26 && m.hasSnrInDb()) m.snrInDb.toString() else "").append(',')
      writer.append(m.constellationType.toString()).append(',')
      writer.append(",") // AgcDb (deprecated per measurement)
      if (Build.VERSION.SDK_INT >= 30) {
        writer.append(if (m.hasBasebandCn0DbHz()) m.basebandCn0DbHz.toString() else "").append(',')
        writer.append(if (m.hasFullInterSignalBiasNanos()) m.fullInterSignalBiasNanos.toString() else "").append(',')
        writer.append(if (m.hasFullInterSignalBiasUncertaintyNanos()) m.fullInterSignalBiasUncertaintyNanos.toString() else "").append(',')
        writer.append(if (m.hasSatelliteInterSignalBiasNanos()) m.satelliteInterSignalBiasNanos.toString() else "").append(',')
        writer.append(if (m.hasSatelliteInterSignalBiasUncertaintyNanos()) m.satelliteInterSignalBiasUncertaintyNanos.toString() else "").append(',')
      } else {
        writer.append(",,,,,")
      }
      writer.append(if (Build.VERSION.SDK_INT >= 29 && m.hasCodeType()) m.codeType else "").append(',')
      writer.append(if (Build.VERSION.SDK_INT >= 29 && c.hasElapsedRealtimeNanos()) c.elapsedRealtimeNanos.toString() else "")
      writer.append('\n')
    }
    epochs++
    measurements += event.measurements.size
    measurementsWithPhase += withPhase
    lastEpochSignals = event.measurements.size
    lastEpochWithPhase = withPhase
    if (epochs % 10 == 0) writer.flush()
  }

  fun writeFix(loc: Location) {
    if (closed) return
    writer.append("Fix,").append(loc.provider ?: "gps").append(',')
    writer.append(loc.latitude.toString()).append(',')
    writer.append(loc.longitude.toString()).append(',')
    writer.append(if (loc.hasAltitude()) loc.altitude.toString() else "").append(',')
    writer.append(if (loc.hasSpeed()) loc.speed.toString() else "").append(',')
    writer.append(if (loc.hasAccuracy()) loc.accuracy.toString() else "").append(',')
    writer.append(if (loc.hasBearing()) loc.bearing.toString() else "").append(',')
    writer.append(loc.time.toString()).append(',')
    if (Build.VERSION.SDK_INT >= 26) {
      writer.append(if (loc.hasSpeedAccuracy()) loc.speedAccuracyMetersPerSecond.toString() else "").append(',')
      writer.append(if (loc.hasBearingAccuracy()) loc.bearingAccuracyDegrees.toString() else "").append(',')
      writer.append(loc.elapsedRealtimeNanos.toString()).append(',')
      writer.append(if (loc.hasVerticalAccuracy()) loc.verticalAccuracyMeters.toString() else "")
    } else {
      writer.append(",,").append(loc.elapsedRealtimeNanos.toString()).append(',')
    }
    writer.append('\n')
    fixes++
    if (loc.hasAccuracy()) lastFixAccuracy = loc.accuracy.toDouble()
  }

  fun writeRtcm(bytes: ByteArray) {
    if (closed || bytes.isEmpty()) return
    val out = rtcmOut ?: BufferedOutputStream(FileOutputStream(rtcmFile, true)).also { rtcmOut = it }
    out.write(bytes)
    rtcmBytes += bytes.size
    if (rtcmBytes % 8192 < bytes.size) out.flush()
  }

  fun close() {
    if (closed) return
    closed = true
    try { writer.flush(); writer.close() } catch (_: Exception) {}
    try { rtcmOut?.flush(); rtcmOut?.close() } catch (_: Exception) {}
  }

  fun status(): WritableMap = Arguments.createMap().apply {
    putBoolean("recording", !closed)
    putString("path", logFile.absolutePath)
    putString("rtcmPath", if (rtcmBytes > 0) rtcmFile.absolutePath else null)
    putDouble("startedAt", startedAt.toDouble())
    putDouble("durationSec", (System.currentTimeMillis() - startedAt) / 1000.0)
    putInt("epochs", epochs)
    putInt("fixes", fixes)
    putDouble("rtcmBytes", rtcmBytes.toDouble())
    putInt("lastEpochSignals", lastEpochSignals)
    putInt("lastEpochWithPhase", lastEpochWithPhase)
    putDouble("phaseShare", if (measurements > 0) measurementsWithPhase.toDouble() / measurements else 0.0)
    putDouble("lastFixAccuracy", lastFixAccuracy)
    putDouble("fileBytes", logFile.length().toDouble())
  }

  companion object {
    fun open(dir: File, note: String, lm: LocationManager): RawGnssRecorder {
      if (!dir.exists() && !dir.mkdirs()) throw IllegalStateException("Cannot create ${dir.absolutePath}")
      val stamp = SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(Date())
      val log = File(dir, "gnss_log_$stamp.txt")
      val rtcm = File(dir, "gnss_log_$stamp.rtcm3")
      val w = BufferedWriter(FileWriter(log), 64 * 1024)
      val hw = if (Build.VERSION.SDK_INT >= 28) lm.gnssHardwareModelName ?: "" else ""
      w.append("# \n# Header Description:\n# \n")
      w.append("# Version: v3.0.0.1 Platform: ${Build.VERSION.RELEASE} Manufacturer: ${Build.MANUFACTURER} Model: ${Build.MODEL} GNSSHardwareModelName: $hw\n")
      w.append("# Recorder: CorsMobilityApp RawGnssRecorder · started ${Date()} · elapsedRealtime ${SystemClock.elapsedRealtime()}\n")
      if (note.isNotBlank()) w.append("# Note: ${note.replace('\n', ' ').take(200)}\n")
      w.append("# \n")
      w.append(
        "# Raw,utcTimeMillis,TimeNanos,LeapSecond,TimeUncertaintyNanos,FullBiasNanos,BiasNanos,BiasUncertaintyNanos," +
          "DriftNanosPerSecond,DriftUncertaintyNanosPerSecond,HardwareClockDiscontinuityCount,Svid,TimeOffsetNanos,State," +
          "ReceivedSvTimeNanos,ReceivedSvTimeUncertaintyNanos,Cn0DbHz,PseudorangeRateMetersPerSecond," +
          "PseudorangeRateUncertaintyMetersPerSecond,AccumulatedDeltaRangeState,AccumulatedDeltaRangeMeters," +
          "AccumulatedDeltaRangeUncertaintyMeters,CarrierFrequencyHz,CarrierCycles,CarrierPhase,CarrierPhaseUncertainty," +
          "MultipathIndicator,SnrInDb,ConstellationType,AgcDb,BasebandCn0DbHz,FullInterSignalBiasNanos," +
          "FullInterSignalBiasUncertaintyNanos,SatelliteInterSignalBiasNanos,SatelliteInterSignalBiasUncertaintyNanos," +
          "CodeType,ChipsetElapsedRealtimeNanos\n"
      )
      w.append(
        "# Fix,Provider,LatitudeDegrees,LongitudeDegrees,AltitudeMeters,SpeedMps,AccuracyMeters,BearingDegrees," +
          "UnixTimeMillis,SpeedAccuracyMps,BearingAccuracyDegrees,elapsedRealtimeNanos,VerticalAccuracyMeters\n"
      )
      w.append("# \n")
      w.flush()
      return RawGnssRecorder(log, rtcm, w)
    }
  }
}

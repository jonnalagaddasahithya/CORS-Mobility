package com.corsmobilityapp.gnss

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.location.GnssMeasurement
import android.location.GnssMeasurementRequest
import android.location.GnssMeasurementsEvent
import android.location.GnssStatus
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import kotlin.math.abs
import kotlin.math.sqrt

/**
 * Raw GNSS + inertial motion source.
 *
 * - Precise locations come from LocationManager.GPS_PROVIDER (the GNSS chip). The fused
 *   provider is deliberately NOT used because it blends Wi-Fi / cell positions that are
 *   metres to tens of metres off and make a stationary marker wander.
 * - NETWORK_PROVIDER (Wi-Fi / cell, ~20–100 m) is also listened to, tagged provider="network",
 *   so the app has an approximate position indoors or while the chip is still searching. JS
 *   only uses it until the first GNSS fix arrives.
 * - GnssStatus reports every satellite in view ("GnssSatellites", 1 Hz): constellation, signal
 *   strength (C/N0), elevation/azimuth, carrier frequency and whether it is used in the fix,
 *   plus time-to-first-fix.
 * - Accelerometer + gyroscope RMS over a short window is emitted so JS can decide whether
 *   the device is physically moving (zero-velocity detection).
 */
class GnssModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext), SensorEventListener {

  override fun getName() = NAME

  private val locationManager =
    reactContext.getSystemService(Context.LOCATION_SERVICE) as LocationManager
  private val sensorManager =
    reactContext.getSystemService(Context.SENSOR_SERVICE) as SensorManager
  private val mainHandler = Handler(Looper.getMainLooper())

  private var running = false

  // --- GNSS status snapshot ---
  private var satsUsed = 0
  private var satsVisible = 0
  private var dualFrequency = false
  private var constellationsUsed = setOf<String>()
  private var rawMeasurementsSupported = false
  private var rawMeasurementCount = 0
  private var meanCn0Used = 0.0
  private var ttffMs = -1
  private var startedAt = 0L
  private var lastSatEmit = 0L
  private var lastGpsFixAt = 0L

  // --- Motion window (ring buffers of squared magnitudes) ---
  private val windowSize = 50 // ~1 s at SENSOR_DELAY_GAME (~50 Hz)
  private val accelSq = DoubleArray(windowSize)
  private val gyroSq = DoubleArray(windowSize)
  private var accelIdx = 0
  private var gyroIdx = 0
  private var accelCount = 0
  private var gyroCount = 0
  private var usingLinearAccel = false
  private var gravityEstimate = SensorManager.GRAVITY_EARTH.toDouble()
  private var lastMotionEmit = 0L

  private val locationListener = object : LocationListener {
    override fun onLocationChanged(location: Location) {
      lastGpsFixAt = SystemClock.elapsedRealtime()
      recorder?.writeFix(location)
      emitLocation(location, "gps")
    }
    override fun onProviderEnabled(provider: String) = emitStatus("provider-enabled")
    override fun onProviderDisabled(provider: String) = emitStatus("provider-disabled")
    @Deprecated("Deprecated in Java")
    override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
  }

  private val networkListener = object : LocationListener {
    override fun onLocationChanged(location: Location) {
      // Only useful while the GNSS chip has nothing recent.
      if (SystemClock.elapsedRealtime() - lastGpsFixAt > 5000) emitLocation(location, "network")
    }
    override fun onProviderEnabled(provider: String) {}
    override fun onProviderDisabled(provider: String) {}
    @Deprecated("Deprecated in Java")
    override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
  }

  private val gnssStatusCallback = object : GnssStatus.Callback() {
    override fun onFirstFix(ttffMillis: Int) {
      ttffMs = ttffMillis
    }

    override fun onSatelliteStatusChanged(status: GnssStatus) {
      var used = 0
      var dual = false
      var cn0Sum = 0.0
      val constellations = mutableSetOf<String>()
      val sats = Arguments.createArray()
      for (i in 0 until status.satelliteCount) {
        val isUsed = status.usedInFix(i)
        val cn0 = status.getCn0DbHz(i).toDouble()
        var freqMHz = -1.0
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && status.hasCarrierFrequencyHz(i)) {
          freqMHz = status.getCarrierFrequencyHz(i) / 1e6
        }
        sats.pushMap(Arguments.createMap().apply {
          putInt("svid", status.getSvid(i))
          putString("constellation", constellationName(status.getConstellationType(i)))
          putDouble("cn0", cn0)
          putDouble("elevation", status.getElevationDegrees(i).toDouble())
          putDouble("azimuth", status.getAzimuthDegrees(i).toDouble())
          putBoolean("used", isUsed)
          putDouble("frequencyMHz", freqMHz)
        })
        if (!isUsed) continue
        used++
        cn0Sum += cn0
        constellations.add(constellationName(status.getConstellationType(i)))
        // L5 / E5a / B2a ~1176.45 MHz, E5b ~1207 MHz
        if (freqMHz in 1164.0..1215.0) dual = true
      }
      satsUsed = used
      satsVisible = status.satelliteCount
      dualFrequency = dual
      constellationsUsed = constellations
      meanCn0Used = if (used > 0) cn0Sum / used else 0.0

      val now = SystemClock.elapsedRealtime()
      if (now - lastSatEmit >= 1000) {
        lastSatEmit = now
        send("GnssSatellites", Arguments.createMap().apply {
          putArray("satellites", sats)
          putInt("satellitesUsed", used)
          putInt("satellitesVisible", status.satelliteCount)
          putBoolean("dualFrequency", dual)
          putInt("ttffMs", ttffMs)
          putDouble("searchingForMs", (now - startedAt).toDouble())
          putDouble("lastGpsFixAgoMs", if (lastGpsFixAt > 0) (now - lastGpsFixAt).toDouble() else -1.0)
        })
      }
    }
  }

  // --- Raw measurements (precision check) ---
  private var rawEpochs = 0
  private var rawStatus = "unknown"
  private var lastRawEmit = 0L
  private var fullTrackingRequested = false

  /**
   * Raw GNSS measurements: what decides whether this phone can go below a metre.
   * Per signal we report code lock / time-of-week (usable pseudorange), and the
   * accumulated delta range (ADR) state, i.e. whether a continuous carrier phase is tracked,
   * which carrier-phase RTK/PPP needs. Emitted as "GnssRaw" at most once a second.
   */
  private val measurementsCallback = object : GnssMeasurementsEvent.Callback() {
    override fun onGnssMeasurementsReceived(event: GnssMeasurementsEvent) {
      rawMeasurementCount = event.measurements.size
      rawEpochs++
      recorder?.writeEpoch(event)
      val now = SystemClock.elapsedRealtime()
      if (now - lastRawEmit < 1000) return
      lastRawEmit = now

      val list = Arguments.createArray()
      for (m in event.measurements) {
        val freqMHz = if (m.hasCarrierFrequencyHz()) m.carrierFrequencyHz / 1e6 else -1.0
        val st = m.state
        val adr = m.accumulatedDeltaRangeState
        list.pushMap(Arguments.createMap().apply {
          putInt("svid", m.svid)
          putString("constellation", constellationName(m.constellationType))
          putDouble("frequencyMHz", freqMHz)
          putDouble("cn0", m.cn0DbHz)
          putBoolean("codeLock", st and GnssMeasurement.STATE_CODE_LOCK != 0)
          putBoolean(
            "towKnown",
            st and (GnssMeasurement.STATE_TOW_DECODED or GnssMeasurement.STATE_TOW_KNOWN) != 0 ||
              st and (GnssMeasurement.STATE_GLO_TOD_DECODED or GnssMeasurement.STATE_GLO_TOD_KNOWN) != 0
          )
          putBoolean("adrValid", adr and GnssMeasurement.ADR_STATE_VALID != 0)
          putBoolean("adrSlip", adr and (GnssMeasurement.ADR_STATE_CYCLE_SLIP or GnssMeasurement.ADR_STATE_RESET) != 0)
          putBoolean("adrHalfCycleResolved", adr and GnssMeasurement.ADR_STATE_HALF_CYCLE_RESOLVED != 0)
          putDouble("adrMeters", m.accumulatedDeltaRangeMeters)
          putDouble("pseudorangeRateUncMps", m.pseudorangeRateUncertaintyMetersPerSecond)
          putInt("multipath", m.multipathIndicator)
        })
      }
      val clock = event.clock
      send("GnssRaw", Arguments.createMap().apply {
        putString("status", rawStatus)
        putInt("epochs", rawEpochs)
        putBoolean("fullTracking", fullTrackingRequested)
        putBoolean("clockHasFullBias", clock.hasFullBiasNanos())
        putInt("clockDiscontinuities", clock.hardwareClockDiscontinuityCount)
        putArray("measurements", list)
      })
    }

    override fun onStatusChanged(status: Int) {
      rawMeasurementsSupported = status == STATUS_READY
      rawStatus = when (status) {
        STATUS_READY -> "ready"
        STATUS_NOT_SUPPORTED -> "not-supported"
        STATUS_LOCATION_DISABLED -> "location-disabled"
        else -> if (Build.VERSION.SDK_INT >= 28 && status == STATUS_NOT_ALLOWED) "not-allowed" else "unknown"
      }
    }
  }

  /** Register for raw measurements, asking for full tracking (no duty cycling) where possible. */
  @SuppressLint("MissingPermission")
  private fun registerRawMeasurements() {
    rawEpochs = 0
    rawStatus = "unknown"
    try {
      if (Build.VERSION.SDK_INT >= 31) {
        val request = GnssMeasurementRequest.Builder().setFullTracking(true).build()
        locationManager.registerGnssMeasurementsCallback(request, { r -> mainHandler.post(r) }, measurementsCallback)
        fullTrackingRequested = true
      } else {
        locationManager.registerGnssMeasurementsCallback(measurementsCallback, mainHandler)
        fullTrackingRequested = false
      }
    } catch (_: Exception) {
      rawMeasurementsSupported = false
      rawStatus = "not-supported"
    }
  }

  /** The chipset's self-declared GNSS capabilities (Android 12+), read by name so older SDKs still build. */
  @ReactMethod
  fun getGnssInfo(promise: Promise) {
    val map = Arguments.createMap()
    map.putString("manufacturer", Build.MANUFACTURER)
    map.putString("model", Build.MODEL)
    map.putInt("sdkInt", Build.VERSION.SDK_INT)
    map.putString("release", Build.VERSION.RELEASE)
    if (Build.VERSION.SDK_INT >= 28) {
      map.putString("hardwareModel", locationManager.gnssHardwareModelName ?: "")
      map.putInt("yearOfHardware", locationManager.gnssYearOfHardware)
    }
    if (Build.VERSION.SDK_INT >= 31) {
      val caps = locationManager.gnssCapabilities
      val out = Arguments.createMap()
      for (name in listOf(
        "hasMeasurements", "hasNavigationMessages", "hasMeasurementCorrections",
        "hasAccumulatedDeltaRange", "hasMeasurementCorrelationVectors", "hasAntennaInfo",
        "hasMsb", "hasMsa", "hasLowPowerMode", "hasSatelliteBlocklist"
      )) {
        try {
          val v = caps.javaClass.getMethod(name).invoke(caps)
          when (v) {
            is Boolean -> out.putBoolean(name, v)
            // Android 14+: CAPABILITY_UNKNOWN = 0, SUPPORTED = 1, UNSUPPORTED = 2
            is Int -> out.putString(name, when (v) { 1 -> "supported"; 2 -> "unsupported"; else -> "unknown" })
            else -> out.putString(name, v?.toString() ?: "null")
          }
        } catch (_: Exception) {}
      }
      map.putMap("capabilities", out)
    }
    promise.resolve(map)
  }

  private fun hasFineLocation() =
    ContextCompat.checkSelfPermission(reactContext, Manifest.permission.ACCESS_FINE_LOCATION) ==
      PackageManager.PERMISSION_GRANTED

  @SuppressLint("MissingPermission")
  @ReactMethod
  fun start(promise: Promise) {
    if (!hasFineLocation()) {
      promise.reject("E_PERMISSION", "ACCESS_FINE_LOCATION not granted")
      return
    }
    if (!locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
      promise.reject("E_GPS_OFF", "GPS is turned off on this device")
      return
    }
    // Checked on the main looper, so it is ordered after any stop() posted before it.
    mainHandler.post {
      if (running) {
        promise.resolve(capabilities())
        return@post
      }
      try {
        // 0 ms / 0 m -> every GNSS epoch the chipset produces (usually 1 Hz).
        locationManager.requestLocationUpdates(
          LocationManager.GPS_PROVIDER, 0L, 0f, locationListener, Looper.getMainLooper()
        )
        locationManager.registerGnssStatusCallback(gnssStatusCallback, mainHandler)
        startedAt = SystemClock.elapsedRealtime()
        ttffMs = -1
        lastGpsFixAt = 0L
        // Approximate Wi-Fi / cell position while the chip searches (indoors, cold start).
        if (locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
          locationManager.requestLocationUpdates(
            LocationManager.NETWORK_PROVIDER, 2000L, 0f, networkListener, Looper.getMainLooper()
          )
          locationManager.getLastKnownLocation(LocationManager.NETWORK_PROVIDER)?.let {
            if (System.currentTimeMillis() - it.time < 120_000) emitLocation(it, "network")
          }
        }
        // A GNSS fix from the last few seconds is as good as a new one.
        locationManager.getLastKnownLocation(LocationManager.GPS_PROVIDER)?.let {
          if (System.currentTimeMillis() - it.time < 5_000) {
            lastGpsFixAt = SystemClock.elapsedRealtime()
            emitLocation(it, "gps")
          }
        }
        registerRawMeasurements()
        startMotionSensors()
        running = true
        promise.resolve(capabilities())
      } catch (e: Exception) {
        promise.reject("E_START", e.message, e)
      }
    }
  }

  @ReactMethod
  fun stop() {
    mainHandler.post {
      if (!running) return@post
      locationManager.removeUpdates(locationListener)
      locationManager.removeUpdates(networkListener)
      locationManager.unregisterGnssStatusCallback(gnssStatusCallback)
      try {
        locationManager.unregisterGnssMeasurementsCallback(measurementsCallback)
      } catch (_: Exception) {}
      sensorManager.unregisterListener(this)
      running = false
    }
  }

  // --- Raw data recorder (for testing CORS post-processing) ---
  private var recorder: RawGnssRecorder? = null

  /** Start saving every raw measurement epoch + GNSS fix (and CORS RTCM bytes via appendRtcm). */
  @ReactMethod
  fun startRawLog(note: String, promise: Promise) {
    mainHandler.post {
      try {
        recorder?.close()
        val dir = java.io.File(reactContext.getExternalFilesDir(null), "gnss_logs")
        recorder = RawGnssRecorder.open(dir, note, locationManager)
        promise.resolve(recorder!!.status())
      } catch (e: Exception) {
        recorder = null
        promise.reject("E_LOG", e.message, e)
      }
    }
  }

  @ReactMethod
  fun stopRawLog(promise: Promise) {
    mainHandler.post {
      val r = recorder
      recorder = null
      if (r == null) {
        promise.resolve(null)
        return@post
      }
      r.close()
      promise.resolve(r.status())
    }
  }

  @ReactMethod
  fun rawLogStatus(promise: Promise) {
    mainHandler.post { promise.resolve(recorder?.status()) }
  }

  /** CORS correction bytes (base64) received by the JS NTRIP client, saved next to the raw log. */
  @ReactMethod
  fun appendRtcm(base64: String) {
    val bytes = try { android.util.Base64.decode(base64, android.util.Base64.DEFAULT) } catch (_: Exception) { return }
    mainHandler.post { recorder?.writeRtcm(bytes) }
  }

  // Required by NativeEventEmitter on the JS side.
  @ReactMethod fun addListener(eventName: String) {}
  @ReactMethod fun removeListeners(count: Int) {}

  private fun capabilities(): WritableMap = Arguments.createMap().apply {
    putBoolean("hasAccelerometer", hasSensor(Sensor.TYPE_ACCELEROMETER))
    putBoolean("hasGyroscope", hasSensor(Sensor.TYPE_GYROSCOPE))
    putBoolean("hasLinearAcceleration", hasSensor(Sensor.TYPE_LINEAR_ACCELERATION))
    putInt("sdkInt", Build.VERSION.SDK_INT)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      putString("gnssHardwareModel", locationManager.gnssHardwareModelName ?: "")
    }
  }

  private fun hasSensor(type: Int) = sensorManager.getDefaultSensor(type) != null

  private fun startMotionSensors() {
    val linear = sensorManager.getDefaultSensor(Sensor.TYPE_LINEAR_ACCELERATION)
    val accel = linear ?: sensorManager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)
    usingLinearAccel = linear != null
    accel?.let { sensorManager.registerListener(this, it, SensorManager.SENSOR_DELAY_GAME, mainHandler) }
    sensorManager.getDefaultSensor(Sensor.TYPE_GYROSCOPE)?.let {
      sensorManager.registerListener(this, it, SensorManager.SENSOR_DELAY_GAME, mainHandler)
    }
    accelCount = 0
    gyroCount = 0
  }

  override fun onSensorChanged(event: SensorEvent) {
    val x = event.values[0].toDouble()
    val y = event.values[1].toDouble()
    val z = event.values[2].toDouble()
    val mag = sqrt(x * x + y * y + z * z)
    when (event.sensor.type) {
      Sensor.TYPE_LINEAR_ACCELERATION -> pushAccel(mag)
      Sensor.TYPE_ACCELEROMETER -> {
        // Remove gravity with a slow low-pass on the magnitude.
        gravityEstimate = 0.98 * gravityEstimate + 0.02 * mag
        pushAccel(abs(mag - gravityEstimate))
      }
      Sensor.TYPE_GYROSCOPE -> {
        gyroSq[gyroIdx] = mag * mag
        gyroIdx = (gyroIdx + 1) % windowSize
        if (gyroCount < windowSize) gyroCount++
      }
    }
    val now = SystemClock.elapsedRealtime()
    if (now - lastMotionEmit >= 200) { // 5 Hz to JS
      lastMotionEmit = now
      emitMotion()
    }
  }

  private fun pushAccel(v: Double) {
    accelSq[accelIdx] = v * v
    accelIdx = (accelIdx + 1) % windowSize
    if (accelCount < windowSize) accelCount++
  }

  override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}

  private fun rms(buf: DoubleArray, count: Int): Double {
    if (count == 0) return -1.0
    var s = 0.0
    for (i in 0 until count) s += buf[i]
    return sqrt(s / count)
  }

  private fun emitMotion() {
    if (accelCount < 10) return
    val map = Arguments.createMap().apply {
      putDouble("accelRms", rms(accelSq, accelCount))
      putDouble("gyroRms", rms(gyroSq, gyroCount))
      putBoolean("linearSensor", usingLinearAccel)
      putDouble("timestamp", System.currentTimeMillis().toDouble())
    }
    send("GnssMotion", map)
  }

  private fun emitLocation(loc: Location, provider: String) {
    val map = Arguments.createMap().apply {
      putString("provider", provider)
      putDouble("meanCn0", meanCn0Used)
      putInt("ttffMs", ttffMs)
      putDouble("latitude", loc.latitude)
      putDouble("longitude", loc.longitude)
      putDouble("altitude", if (loc.hasAltitude()) loc.altitude else Double.NaN)
      putDouble("accuracy", if (loc.hasAccuracy()) loc.accuracy.toDouble() else -1.0)
      putDouble("speed", if (loc.hasSpeed()) loc.speed.toDouble() else -1.0)
      putDouble("bearing", if (loc.hasBearing()) loc.bearing.toDouble() else -1.0)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        putDouble("verticalAccuracy", if (loc.hasVerticalAccuracy()) loc.verticalAccuracyMeters.toDouble() else -1.0)
        putDouble("speedAccuracy", if (loc.hasSpeedAccuracy()) loc.speedAccuracyMetersPerSecond.toDouble() else -1.0)
      }
      putDouble("timestamp", loc.time.toDouble())
      putInt("satellitesUsed", satsUsed)
      putInt("satellitesVisible", satsVisible)
      putBoolean("dualFrequency", dualFrequency)
      putArray("constellations", Arguments.fromList(constellationsUsed.toList()))
      putBoolean("rawMeasurements", rawMeasurementsSupported && rawMeasurementCount > 0)
      putBoolean("isMock", if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) loc.isMock else loc.isFromMockProvider)
    }
    send("GnssLocation", map)
  }

  private fun emitStatus(status: String) {
    send("GnssStatus", Arguments.createMap().apply { putString("status", status) })
  }

  private fun send(event: String, payload: WritableMap) {
    if (!reactContext.hasActiveReactInstance()) return
    reactContext
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit(event, payload)
  }

  override fun invalidate() {
    mainHandler.post {
      recorder?.close()
      recorder = null
    }
    stop()
    super.invalidate()
  }

  companion object {
    const val NAME = "GnssModule"

    fun constellationName(type: Int) = when (type) {
      GnssStatus.CONSTELLATION_GPS -> "GPS"
      GnssStatus.CONSTELLATION_GLONASS -> "GLONASS"
      GnssStatus.CONSTELLATION_GALILEO -> "Galileo"
      GnssStatus.CONSTELLATION_BEIDOU -> "BeiDou"
      GnssStatus.CONSTELLATION_QZSS -> "QZSS"
      GnssStatus.CONSTELLATION_IRNSS -> "NavIC"
      GnssStatus.CONSTELLATION_SBAS -> "SBAS"
      else -> "Other"
    }
  }
}

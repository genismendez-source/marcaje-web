import JSZip from 'jszip';
import type {CloudConfig} from './types';

function buildSettingsGradle(): string {
  return `pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "ACEControlHorarioAndroid16"
include(":app")
`;
}

function buildRootGradle(): string {
  return `plugins {
    id("com.android.application") version "8.9.1" apply false
    id("org.jetbrains.kotlin.android") version "2.1.10" apply false
    id("org.jetbrains.kotlin.plugin.compose") version "2.1.10" apply false
}
`;
}

function buildGradleProperties(): string {
  return `org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=UTF-8
android.useAndroidX=true
kotlin.code.style=official
android.nonTransitiveRClass=true
`;
}

function buildAppGradle(): string {
  return `plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "es.serviciostecnologicosai.acehorario"
    compileSdk = 36

    defaultConfig {
        applicationId = "es.serviciostecnologicosai.acehorario"
        minSdk = 26
        targetSdk = 36
        versionCode = 12
        versionName = "20.12-android16"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2025.04.00")
    implementation(composeBom)
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-compose:1.10.1")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.security:security-crypto:1.1.0-alpha06")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.bouncycastle:bcprov-jdk18on:1.80")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
}
`;
}

function buildAndroidManifest(): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">

    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />

    <application
        android:allowBackup="false"
        android:icon="@android:drawable/ic_menu_recent_history"
        android:label="ACE Horario"
        android:supportsRtl="true"
        android:theme="@android:style/Theme.Material.Light.NoActionBar"
        android:usesCleartextTraffic="false">
        <activity
            android:name=".MainActivity"
            android:exported="true"
            android:windowSoftInputMode="adjustResize">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
`;
}

function buildAceCryptoKt(): string {
  return `package es.serviciostecnologicosai.acehorario

import android.content.Context
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer
import org.json.JSONArray
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.SecureRandom
import java.time.ZonedDateTime
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.UUID
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec

data class DeviceIdentity(
    val equipoId: String,
    val privateKeyHex: String,
    val publicKeyHex: String
) {
    fun enrollmentCode(): String = "$equipoId:$publicKeyHex"
}

object AceCrypto {
    private const val PREFS_NAME = "ace_v3_secure_identity"
    private val ISO_UTC: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss'+00:00'")
    private val ISO_LOCAL: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ssXXX")
    private val FECHA_ES: DateTimeFormatter = DateTimeFormatter.ofPattern("dd/MM/yyyy")
    private val HORA_ES: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm:ss")

    fun loadOrCreateIdentity(context: Context): DeviceIdentity {
        val masterKey = MasterKey.Builder(context)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        val prefs = EncryptedSharedPreferences.create(
            context,
            PREFS_NAME,
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
        )
        val existingId = prefs.getString("equipo_id", null)
        val existingPriv = prefs.getString("priv_hex", null)
        val existingPub = prefs.getString("pub_hex", null)
        if (!existingId.isNullOrBlank() && existingPriv?.length == 64 && existingPub?.length == 64) {
            return DeviceIdentity(existingId, existingPriv, existingPub)
        }

        val priv = Ed25519PrivateKeyParameters(SecureRandom())
        val pub = priv.generatePublicKey()
        val id = UUID.randomUUID().toString()
        val privHex = priv.encoded.toHex()
        val pubHex = pub.encoded.toHex()

        prefs.edit()
            .putString("equipo_id", id)
            .putString("priv_hex", privHex)
            .putString("pub_hex", pubHex)
            .apply()

        return DeviceIdentity(id, privHex, pubHex)
    }

    fun formatUtcIso(now: ZonedDateTime): String = now.withZoneSameInstant(ZoneOffset.UTC).format(ISO_UTC)
    fun formatLocalIso(now: ZonedDateTime): String = now.format(ISO_LOCAL)
    fun formatFecha(now: ZonedDateTime): String = now.format(FECHA_ES)
    fun formatHora(now: ZonedDateTime): String = now.format(HORA_ES)

    fun extraRegistro(
        fecha: String,
        hora: String,
        nombre: String,
        dep: String,
        jornada: String,
        horario: String,
        desvio: Double?
    ): String {
        return JSONArray().apply {
            put(fecha)
            put(hora)
            put(nombre)
            put(dep)
            put(jornada)
            put(horario)
            put(desvio ?: org.json.JSONObject.NULL)
        }.toString()
    }

    fun canonicalPayload(
        equipoId: String,
        seq: Int,
        eventoUuid: String,
        hashAnterior: String,
        empleado: String,
        tipo: String,
        momentoUtc: String,
        selladoUtc: String,
        extra: String
    ): String {
        return JSONArray().apply {
            put("v3")
            put("registros")
            put(equipoId)
            put(seq)
            put(eventoUuid)
            put(hashAnterior)
            put(empleado)
            put(tipo)
            put("FICHAJE")
            put("")
            put(momentoUtc)
            put(selladoUtc)
            put(extra)
        }.toString()
    }

    fun sha256Hex(payload: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(payload).toHex()

    fun signEd25519Hex(payload: ByteArray, privateKeyHex: String): String {
        val priv = Ed25519PrivateKeyParameters(privateKeyHex.hexToBytes(), 0)
        val signer = Ed25519Signer()
        signer.init(true, priv)
        signer.update(payload, 0, payload.size)
        return signer.generateSignature().toHex()
    }

    fun verifyEmployeePassword(clave: String, stored: String): Boolean {
        if (clave.isEmpty() || stored.isEmpty()) return false
        if (stored.startsWith("pbkdf2$")) {
            val parts = stored.split("$")
            if (parts.size != 4) return false
            val iter = parts[1].toIntOrNull() ?: return false
            val salt = parts[2].hexToBytes()
            val expected = parts[3].lowercase()
            val spec = PBEKeySpec(clave.toCharArray(), salt, iter, (expected.length / 2) * 8)
            val skf = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
            val derived = skf.generateSecret(spec).encoded.toHex()
            return MessageDigest.isEqual(
                derived.toByteArray(StandardCharsets.UTF_8),
                expected.toByteArray(StandardCharsets.UTF_8)
            )
        }
        return MessageDigest.isEqual(
            clave.toByteArray(StandardCharsets.UTF_8),
            stored.toByteArray(StandardCharsets.UTF_8)
        )
    }

    private fun ByteArray.toHex(): String = joinToString("") { "%02x".format(it) }

    private fun String.hexToBytes(): ByteArray {
        val out = ByteArray(length / 2)
        for (i in out.indices) {
            out[i] = substring(i * 2, i * 2 + 2).toInt(16).toByte()
        }
        return out
    }
}
`;
}

function buildAceDatabaseKt(): string {
  return `package es.serviciostecnologicosai.acehorario

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper

data class RegistroLocal(
    val eventoUuid: String,
    val equipoId: String,
    val seq: Int,
    val firma: String,
    val fecha: String,
    val hora: String,
    val tipoRegistro: String,
    val numEmpleado: String,
    val nombreApellidos: String,
    val departamento: String,
    val tipoJornada: String,
    val horario: String,
    val timestampSellado: String,
    val hashEvento: String,
    val hashAnterior: String,
    val timestampUtc: String,
    val desvioRelojS: Double?,
    val hashVer: Int = 3,
    val origen: String = "FICHAJE_MOVIL"
)

class AceDatabase(context: Context) : SQLiteOpenHelper(context, "ace_movil_v3.db", null, 1) {

    override fun onConfigure(db: SQLiteDatabase) {
        super.onConfigure(db)
        db.enableWriteAheadLogging()
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("""
            CREATE TABLE IF NOT EXISTS registros (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                evento_uuid TEXT UNIQUE NOT NULL,
                equipo_id TEXT NOT NULL,
                seq INTEGER NOT NULL,
                firma TEXT NOT NULL,
                fecha TEXT NOT NULL,
                hora TEXT NOT NULL,
                tipo_registro TEXT NOT NULL,
                num_empleado TEXT NOT NULL,
                nombre_apellidos TEXT NOT NULL,
                departamento TEXT NOT NULL,
                tipo_jornada TEXT NOT NULL,
                horario TEXT NOT NULL,
                timestamp_sellado TEXT NOT NULL,
                hash_evento TEXT NOT NULL,
                hash_anterior TEXT NOT NULL,
                timestamp_utc TEXT NOT NULL,
                desvio_reloj_s REAL,
                hash_ver INTEGER NOT NULL DEFAULT 3,
                origen TEXT NOT NULL DEFAULT 'FICHAJE_MOVIL'
            )
        """)
        db.execSQL("CREATE UNIQUE INDEX IF NOT EXISTS ux_reg_equipo_seq ON registros(equipo_id, seq)")
        db.execSQL("""
            CREATE TRIGGER IF NOT EXISTS trg_registros_no_update BEFORE UPDATE ON registros
            BEGIN SELECT RAISE(ABORT, 'Registro inalterable'); END
        """)
        db.execSQL("""
            CREATE TRIGGER IF NOT EXISTS trg_registros_no_delete BEFORE DELETE ON registros
            BEGIN SELECT RAISE(ABORT, 'Registro inalterable'); END
        """)
        db.execSQL("CREATE TABLE IF NOT EXISTS nube_v3_estado (clave TEXT PRIMARY KEY, valor TEXT NOT NULL)")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit

    fun ultimoPropio(equipoId: String): Pair<Int, String> {
        readableDatabase.rawQuery(
            "SELECT seq, hash_evento FROM registros WHERE equipo_id=? AND hash_ver=3 ORDER BY seq DESC LIMIT 1",
            arrayOf(equipoId)
        ).use { c ->
            return if (c.moveToFirst()) c.getInt(0) to c.getString(1) else 0 to "GENESIS"
        }
    }

    fun insertarRegistro(r: RegistroLocal): Boolean {
        val cv = ContentValues().apply {
            put("evento_uuid", r.eventoUuid)
            put("equipo_id", r.equipoId)
            put("seq", r.seq)
            put("firma", r.firma)
            put("fecha", r.fecha)
            put("hora", r.hora)
            put("tipo_registro", r.tipoRegistro)
            put("num_empleado", r.numEmpleado)
            put("nombre_apellidos", r.nombreApellidos)
            put("departamento", r.departamento)
            put("tipo_jornada", r.tipoJornada)
            put("horario", r.horario)
            put("timestamp_sellado", r.timestampSellado)
            put("hash_evento", r.hashEvento)
            put("hash_anterior", r.hashAnterior)
            put("timestamp_utc", r.timestampUtc)
            if (r.desvioRelojS != null) put("desvio_reloj_s", r.desvioRelojS) else putNull("desvio_reloj_s")
            put("hash_ver", r.hashVer)
            put("origen", r.origen)
        }
        return writableDatabase.insertWithOnConflict("registros", null, cv, SQLiteDatabase.CONFLICT_IGNORE) != -1L
    }

    fun leerEstado(clave: String, defecto: String = "0"): String {
        readableDatabase.rawQuery("SELECT valor FROM nube_v3_estado WHERE clave=?", arrayOf(clave)).use { c ->
            return if (c.moveToFirst()) c.getString(0) else defecto
        }
    }

    fun guardarEstado(clave: String, valor: String) {
        val cv = ContentValues().apply {
            put("clave", clave)
            put("valor", valor)
        }
        writableDatabase.insertWithOnConflict("nube_v3_estado", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun pendientesSubida(equipoId: String): List<RegistroLocal> {
        val desde = leerEstado("subido_seq_registros", "0").toIntOrNull() ?: 0
        val out = mutableListOf<RegistroLocal>()
        readableDatabase.rawQuery(
            "SELECT evento_uuid, equipo_id, seq, firma, fecha, hora, tipo_registro, num_empleado, nombre_apellidos, departamento, tipo_jornada, horario, timestamp_sellado, hash_evento, hash_anterior, timestamp_utc, desvio_reloj_s, hash_ver, origen FROM registros WHERE equipo_id=? AND hash_ver=3 AND seq>? ORDER BY seq ASC LIMIT 200",
            arrayOf(equipoId, desde.toString())
        ).use { c ->
            while (c.moveToNext()) {
                out.add(
                    RegistroLocal(
                        eventoUuid = c.getString(0),
                        equipoId = c.getString(1),
                        seq = c.getInt(2),
                        firma = c.getString(3),
                        fecha = c.getString(4),
                        hora = c.getString(5),
                        tipoRegistro = c.getString(6),
                        numEmpleado = c.getString(7),
                        nombreApellidos = c.getString(8),
                        departamento = c.getString(9),
                        tipoJornada = c.getString(10),
                        horario = c.getString(11),
                        timestampSellado = c.getString(12),
                        hashEvento = c.getString(13),
                        hashAnterior = c.getString(14),
                        timestampUtc = c.getString(15),
                        desvioRelojS = if (c.isNull(16)) null else c.getDouble(16),
                        hashVer = c.getInt(17),
                        origen = c.getString(18)
                    )
                )
            }
        }
        return out
    }

    fun listarPorEmpleado(numEmpleado: String?): List<RegistroLocal> {
        val out = mutableListOf<RegistroLocal>()
        val sql = if (numEmpleado.isNullOrBlank()) {
            "SELECT evento_uuid, equipo_id, seq, firma, fecha, hora, tipo_registro, num_empleado, nombre_apellidos, departamento, tipo_jornada, horario, timestamp_sellado, hash_evento, hash_anterior, timestamp_utc, desvio_reloj_s, hash_ver, origen FROM registros ORDER BY timestamp_utc DESC LIMIT 300"
        } else {
            "SELECT evento_uuid, equipo_id, seq, firma, fecha, hora, tipo_registro, num_empleado, nombre_apellidos, departamento, tipo_jornada, horario, timestamp_sellado, hash_evento, hash_anterior, timestamp_utc, desvio_reloj_s, hash_ver, origen FROM registros WHERE num_empleado=? ORDER BY timestamp_utc DESC LIMIT 300"
        }
        val args = if (numEmpleado.isNullOrBlank()) emptyArray() else arrayOf(numEmpleado)
        readableDatabase.rawQuery(sql, args).use { c ->
            while (c.moveToNext()) {
                out.add(
                    RegistroLocal(
                        eventoUuid = c.getString(0),
                        equipoId = c.getString(1),
                        seq = c.getInt(2),
                        firma = c.getString(3),
                        fecha = c.getString(4),
                        hora = c.getString(5),
                        tipoRegistro = c.getString(6),
                        numEmpleado = c.getString(7),
                        nombreApellidos = c.getString(8),
                        departamento = c.getString(9),
                        tipoJornada = c.getString(10),
                        horario = c.getString(11),
                        timestampSellado = c.getString(12),
                        hashEvento = c.getString(13),
                        hashAnterior = c.getString(14),
                        timestampUtc = c.getString(15),
                        desvioRelojS = if (c.isNull(16)) null else c.getDouble(16),
                        hashVer = c.getInt(17),
                        origen = c.getString(18)
                    )
                )
            }
        }
        return out
    }
}
`;
}

function buildAceCloudClientKt(defaultUrl: string): string {
  return `package es.serviciostecnologicosai.acehorario

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.util.concurrent.TimeUnit

data class CloudCredentials(
    val supabaseUrl: String,
    val supabaseAnonKey: String,
    val claveId: String,
    val secreto: String
)

data class EmpleadoRemoto(
    val numEmpleado: String,
    val nombre: String,
    val departamento: String,
    val jornada: String,
    val horarioManana: String,
    val horarioTarde: String,
    val clave: String,
    val activo: Boolean
)

class AceCloudClient {
    companion object {
        const val GITHUB_INFO_URL = "https://raw.githubusercontent.com/genismendez-source/ace-licencias/main/ace_info.json"
        const val SUPABASE_HOST_FIJO = "zjpyafuyuccwnukhcmlk.supabase.co"
        const val DEFAULT_URL = "${defaultUrl || 'https://zjpyafuyuccwnukhcmlk.supabase.co'}"
    }

    private val http = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(25, TimeUnit.SECONDS)
        .build()

    private val jsonType = "application/json; charset=utf-8".toMediaType()

    fun isValidSupabaseUrl(url: String): Boolean {
        return try {
            val uri = URI(url.trim())
            val host = uri.host?.lowercase() ?: return false
            uri.scheme == "https" && (host == SUPABASE_HOST_FIJO || host.endsWith(".supabase.co"))
        } catch (_: Exception) {
            false
        }
    }

    fun discoverFromGitHub(): Pair<String, String> {
        val req = Request.Builder()
            .url(GITHUB_INFO_URL)
            .header("Cache-Control", "no-cache")
            .build()
        http.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) error("HTTP \${resp.code} leyendo ace_info.json")
            val obj = JSONObject(resp.body?.string().orEmpty())
            val url = obj.optString("cloud_supabase_url").trim().trimEnd('/')
            val key = obj.optString("cloud_supabase_anon_key").trim()
            if (!isValidSupabaseUrl(url) || key.length <= 20) error("ace_info.json sin credenciales válidas")
            return url to key
        }
    }

    private fun rpc(creds: CloudCredentials, name: String, params: JSONObject = JSONObject()): String {
        if (!isValidSupabaseUrl(creds.supabaseUrl)) error("URL de Supabase no autorizada")
        params.put("p_clave_id", creds.claveId.trim())
        params.put("p_secreto", creds.secreto.trim())

        val req = Request.Builder()
            .url("\${creds.supabaseUrl.trimEnd('/')}/rest/v1/rpc/$name")
            .post(params.toString().toRequestBody(jsonType))
            .header("apikey", creds.supabaseAnonKey.trim())
            .header("Authorization", "Bearer \${creds.supabaseAnonKey.trim()}")
            .header("Accept", "application/json")
            .build()

        http.newCall(req).execute().use { resp ->
            val body = resp.body?.string().orEmpty()
            if (!resp.isSuccessful) error("HTTP \${resp.code}: \${body.take(250)}")
            return body
        }
    }

    fun listarEmpleados(creds: CloudCredentials): Map<String, EmpleadoRemoto> {
        val raw = rpc(creds, "ace_listar_empleados")
        val arr = if (raw.isBlank()) JSONArray() else JSONArray(raw)
        val out = mutableMapOf<String, EmpleadoRemoto>()
        for (i in 0 until arr.length()) {
            val r = arr.getJSONObject(i)
            val num = r.optString("num_empleado").trim()
            if (num.isNotEmpty()) {
                out[num] = EmpleadoRemoto(
                    numEmpleado = num,
                    nombre = r.optString("nombre"),
                    departamento = r.optString("departamento"),
                    jornada = r.optString("jornada", "Normal"),
                    horarioManana = r.optString("horario_manana"),
                    horarioTarde = r.optString("horario_tarde"),
                    clave = r.optString("clave"),
                    activo = r.optBoolean("activo", true)
                )
            }
        }
        return out
    }

    fun subirRegistrosV3(creds: CloudCredentials, registros: List<RegistroLocal>) {
        if (registros.isEmpty()) return
        val arr = JSONArray()
        for (r in registros) {
            arr.put(JSONObject().apply {
                put("evento_uuid", r.eventoUuid)
                put("equipo_id", r.equipoId)
                put("seq", r.seq)
                put("firma", r.firma)
                put("fecha", r.fecha)
                put("hora", r.hora)
                put("tipo_registro", r.tipoRegistro)
                put("num_empleado", r.numEmpleado)
                put("nombre_apellidos", r.nombreApellidos)
                put("departamento", r.departamento)
                put("tipo_jornada", r.tipoJornada)
                put("horario", r.horario)
                put("timestamp_sellado", r.timestampSellado)
                put("hash_evento", r.hashEvento)
                put("hash_anterior", r.hashAnterior)
                put("timestamp_utc", r.timestampUtc)
                put("desvio_reloj_s", r.desvioRelojS ?: JSONObject.NULL)
                put("hash_ver", 3)
                put("origen", r.origen)
            })
        }
        rpc(creds, "ace_v3_subir_eventos", JSONObject().apply {
            put("p_tabla", "registros")
            put("p_eventos", arr)
        })
    }

    fun descargarRegistrosV3(creds: CloudCredentials, db: AceDatabase): Int {
        var desde = db.leerEstado("desde_id_registros", "0").toIntOrNull() ?: 0
        var total = 0
        while (true) {
            val raw = rpc(creds, "ace_v3_listar_eventos", JSONObject().apply {
                put("p_tabla", "registros")
                put("p_desde_id", desde)
                put("p_limite", 500)
            })
            val arr = if (raw.isBlank()) JSONArray() else JSONArray(raw)
            var maxId = desde
            for (i in 0 until arr.length()) {
                val r = arr.getJSONObject(i)
                val id = r.optInt("id", 0)
                if (id > maxId) maxId = id
                val uuid = r.optString("evento_uuid")
                val firma = r.optString("firma")
                if (uuid.isNotBlank() && firma.isNotBlank()) {
                    val inserted = db.insertarRegistro(
                        RegistroLocal(
                            eventoUuid = uuid,
                            equipoId = r.optString("equipo_id"),
                            seq = r.optInt("seq", 0),
                            firma = firma,
                            fecha = r.optString("fecha"),
                            hora = r.optString("hora"),
                            tipoRegistro = r.optString("tipo_registro"),
                            numEmpleado = r.optString("num_empleado"),
                            nombreApellidos = r.optString("nombre_apellidos"),
                            departamento = r.optString("departamento"),
                            tipoJornada = r.optString("tipo_jornada", "Normal"),
                            horario = r.optString("horario"),
                            timestampSellado = r.optString("timestamp_sellado"),
                            hashEvento = r.optString("hash_evento"),
                            hashAnterior = r.optString("hash_anterior"),
                            timestampUtc = r.optString("timestamp_utc"),
                            desvioRelojS = if (r.isNull("desvio_reloj_s")) null else r.optDouble("desvio_reloj_s"),
                            hashVer = 3,
                            origen = r.optString("origen", "FICHAJE_NUBE")
                        )
                    )
                    if (inserted) total++
                }
            }
            if (maxId > desde) {
                desde = maxId
                db.guardarEstado("desde_id_registros", desde.toString())
            }
            if (arr.length() < 500) break
        }
        return total
    }
}
`;
}

function buildMainActivityKt(): string {
  return `package es.serviciostecnologicosai.acehorario

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AccessTime
import androidx.compose.material.icons.filled.CloudSync
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.nio.charset.StandardCharsets
import java.time.ZonedDateTime
import java.util.UUID

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val identity = AceCrypto.loadOrCreateIdentity(this)
        val db = AceDatabase(this)
        val cloud = AceCloudClient()

        setContent {
            MaterialTheme(
                colorScheme = lightColorScheme(
                    primary = Color(0xFF0F3D6E),
                    secondary = Color(0xFF0D9488),
                    surface = Color(0xFFF8FAFC)
                )
            ) {
                AceHorarioApp(identity = identity, db = db, cloud = cloud)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AceHorarioApp(identity: DeviceIdentity, db: AceDatabase, cloud: AceCloudClient) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val prefs = remember { context.getSharedPreferences("ace_cloud_cfg", Context.MODE_PRIVATE) }

    var tab by remember { mutableIntStateOf(0) }
    var now by remember { mutableStateOf(ZonedDateTime.now()) }
    var supabaseUrl by remember { mutableStateOf(prefs.getString("url", AceCloudClient.DEFAULT_URL) ?: AceCloudClient.DEFAULT_URL) }
    var supabaseKey by remember { mutableStateOf(prefs.getString("key", "") ?: "") }
    var claveId by remember { mutableStateOf(prefs.getString("clave_id", "001") ?: "001") }
    var secreto by remember { mutableStateOf(prefs.getString("secreto", "") ?: "") }
    var numLocal by remember { mutableStateOf("001") }
    var claveUsuario by remember { mutableStateOf("") }
    var empleados by remember { mutableStateOf<Map<String, EmpleadoRemoto>>(emptyMap()) }
    var registros by remember { mutableStateOf(db.listarPorEmpleado(null)) }
    var mensaje by remember { mutableStateOf("Listo para fichar con firma Ed25519 (ACE v3)") }

    LaunchedEffect(Unit) {
        while (true) {
            now = ZonedDateTime.now()
            delay(1000)
        }
    }

    fun creds() = CloudCredentials(supabaseUrl, supabaseKey, claveId, secreto)

    fun sincronizar() {
        scope.launch {
            mensaje = "Sincronizando con Supabase ACE v3…"
            try {
                withContext(Dispatchers.IO) {
                    if (supabaseKey.isBlank()) {
                        val (u, k) = cloud.discoverFromGitHub()
                        supabaseUrl = u
                        supabaseKey = k
                        prefs.edit().putString("url", u).putString("key", k).apply()
                    }
                    val c = creds()
                    val emps = cloud.listarEmpleados(c)
                    val pendientes = db.pendientesSubida(identity.equipoId)
                    if (pendientes.isNotEmpty()) {
                        cloud.subirRegistrosV3(c, pendientes)
                        db.guardarEstado("subido_seq_registros", pendientes.maxOf { it.seq }.toString())
                    }
                    val bajados = cloud.descargarRegistrosV3(c, db)
                    withContext(Dispatchers.Main) {
                        empleados = emps
                        registros = db.listarPorEmpleado(null)
                        mensaje = "Sincronizado: \${emps.size} empleados · \${pendientes.size} subidos · $bajados nuevos"
                    }
                }
            } catch (e: Exception) {
                mensaje = "Error de nube: \${e.message}"
            }
        }
    }

    fun fichar(tipo: String) {
        val empKey = "\${claveId.trim()}.\${numLocal.trim()}"
        val emp = empleados[empKey]
        if (emp == null) {
            mensaje = "Empleado $empKey no encontrado. Sincroniza la nube primero."
            return
        }
        if (!AceCrypto.verifyEmployeePassword(claveUsuario.trim(), emp.clave)) {
            mensaje = "Clave de usuario incorrecta para $empKey."
            return
        }
        val instante = ZonedDateTime.now()
        val (seqAnt, hashAnt) = db.ultimoPropio(identity.equipoId)
        val seq = seqAnt + 1
        val fecha = AceCrypto.formatFecha(instante)
        val hora = AceCrypto.formatHora(instante)
        val utc = AceCrypto.formatUtcIso(instante)
        val localIso = AceCrypto.formatLocalIso(instante)
        val horario = listOfNotNull(
            emp.horarioManana.takeIf { it.isNotBlank() }?.let { "M: $it" },
            emp.horarioTarde.takeIf { it.isNotBlank() }?.let { "T: $it" }
        ).joinToString(" | ").ifBlank { "Sin horario" }
        val uuid = UUID.randomUUID().toString()
        val extra = AceCrypto.extraRegistro(fecha, hora, emp.nombre, emp.departamento, emp.jornada, horario, null)
        val canon = AceCrypto.canonicalPayload(identity.equipoId, seq, uuid, hashAnt, empKey, tipo, utc, localIso, extra)
        val bytes = canon.toByteArray(StandardCharsets.UTF_8)
        val hash = AceCrypto.sha256Hex(bytes)
        val firma = AceCrypto.signEd25519Hex(bytes, identity.privateKeyHex)

        db.insertarRegistro(
            RegistroLocal(
                eventoUuid = uuid,
                equipoId = identity.equipoId,
                seq = seq,
                firma = firma,
                fecha = fecha,
                hora = hora,
                tipoRegistro = tipo,
                numEmpleado = empKey,
                nombreApellidos = emp.nombre,
                departamento = emp.departamento,
                tipoJornada = emp.jornada,
                horario = horario,
                timestampSellado = localIso,
                hashEvento = hash,
                hashAnterior = hashAnt,
                timestampUtc = utc,
                desvioRelojS = null
            )
        )
        claveUsuario = ""
        registros = db.listarPorEmpleado(null)
        mensaje = "Marcaje $tipo firmado (seq #$seq · \${hash.take(12)}…)"
        sincronizar()
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("ACE Control Horario", fontWeight = FontWeight.Bold) },
                actions = {
                    IconButton(onClick = { sincronizar() }) {
                        Icon(Icons.Default.CloudSync, contentDescription = "Sincronizar")
                    }
                }
            )
        },
        bottomBar = {
            NavigationBar {
                NavigationBarItem(selected = tab == 0, onClick = { tab = 0 }, icon = { Icon(Icons.Default.AccessTime, null) }, label = { Text("Fichar") })
                NavigationBarItem(selected = tab == 1, onClick = { tab = 1 }, icon = { Icon(Icons.Default.History, null) }, label = { Text("Marcajes") })
                NavigationBarItem(selected = tab == 2, onClick = { tab = 2 }, icon = { Icon(Icons.Default.Settings, null) }, label = { Text("Nube") })
            }
        }
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Text(mensaje, style = MaterialTheme.typography.bodySmall, color = Color(0xFF475569))

            when (tab) {
                0 -> {
                    Card(modifier = Modifier.fillMaxWidth()) {
                        Column(modifier = Modifier.padding(16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                            Text(AceCrypto.formatHora(now), fontSize = 36.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace)
                            Text(AceCrypto.formatFecha(now), color = Color(0xFF64748B))
                        }
                    }
                    OutlinedTextField(value = numLocal, onValueChange = { numLocal = it }, label = { Text("Nº Empleado") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                    OutlinedTextField(value = claveUsuario, onValueChange = { claveUsuario = it }, label = { Text("Clave de usuario") }, visualTransformation = PasswordVisualTransformation(), modifier = Modifier.fillMaxWidth(), singleLine = true)
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(onClick = { fichar("ENTRADA") }, modifier = Modifier.weight(1f).height(54.dp), colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF047857))) { Text("Entrada") }
                        Button(onClick = { fichar("SALIDA") }, modifier = Modifier.weight(1f).height(54.dp), colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFBE123C))) { Text("Salida") }
                    }
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton(onClick = { fichar("INICIO PAUSA") }, modifier = Modifier.weight(1f).height(48.dp)) { Text("Inicio pausa") }
                        OutlinedButton(onClick = { fichar("FIN PAUSA") }, modifier = Modifier.weight(1f).height(48.dp)) { Text("Fin pausa") }
                    }
                }
                1 -> {
                    LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        items(registros) { r ->
                            Card(modifier = Modifier.fillMaxWidth()) {
                                Column(modifier = Modifier.padding(12.dp)) {
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text("\${r.tipoRegistro} · \${r.numEmpleado}", fontWeight = FontWeight.SemiBold)
                                        Text("\${r.fecha} \${r.hora}", fontFamily = FontFamily.Monospace, fontSize = 13.sp)
                                    }
                                    Text("\${r.nombreApellidos} · seq #\${r.seq} · \${r.hashEvento.take(14)}…", fontSize = 12.sp, color = Color(0xFF64748B))
                                }
                            }
                        }
                    }
                }
                2 -> {
                    OutlinedTextField(value = claveId, onValueChange = { claveId = it }, label = { Text("clave_id (Empresa)") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                    OutlinedTextField(value = secreto, onValueChange = { secreto = it }, label = { Text("secreto (cloud_secreto.json)") }, visualTransformation = PasswordVisualTransformation(), modifier = Modifier.fillMaxWidth(), singleLine = true)
                    Button(onClick = {
                        prefs.edit().putString("clave_id", claveId).putString("secreto", secreto).apply()
                        sincronizar()
                    }, modifier = Modifier.fillMaxWidth()) {
                        Text("Guardar credenciales y sincronizar")
                    }
                    HorizontalDivider()
                    Text("Código de enrolamiento (Supabase _ace_dispositivos · tipo MOVIL):", fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                    SelectionCard(code = identity.enrollmentCode()) {
                        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                        cm.setPrimaryClip(ClipData.newPlainText("ACE Enrolamiento", identity.enrollmentCode()))
                        mensaje = "Código de enrolamiento copiado al portapapeles"
                    }
                }
            }
        }
    }
}

@Composable
private fun SelectionCard(code: String, onCopy: () -> Unit) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Row(modifier = Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(code, modifier = Modifier.weight(1f), fontFamily = FontFamily.Monospace, fontSize = 11.sp)
            IconButton(onClick = onCopy) {
                Icon(Icons.Default.ContentCopy, contentDescription = "Copiar")
            }
        }
    }
}
`;
}

function buildGithubActionYml(): string {
  return `name: Compilar APK Android 16 (ACE Control Horario)

on:
  push:
    branches: [ main, master ]
  workflow_dispatch:

jobs:
  build-apk:
    runs-on: ubuntu-latest
    steps:
      - name: Descargar código
        uses: actions/checkout@v4

      - name: Configurar Java 17
        uses: actions/setup-java@v4
        with:
          distribution: temurin
          java-version: "17"

      - name: Configurar Android SDK 36 (Android 16)
        uses: android-actions/setup-android@v3

      - name: Instalar plataforma Android 16 (API 36)
        run: sdkmanager "platforms;android-36" "build-tools;36.0.0"

      - name: Compilar APK
        uses: gradle/actions/setup-gradle@v4
        with:
          gradle-version: "8.13"

      - name: Generar APK Debug y Release
        run: gradle assembleDebug assembleRelease

      - name: Publicar APK descargable
        uses: actions/upload-artifact@v4
        with:
          name: ACE-ControlHorario-Android16-APK
          path: |
            app/build/outputs/apk/debug/*.apk
            app/build/outputs/apk/release/*.apk
`;
}

function buildReadmeMd(): string {
  return `# ACE Control Horario — APK Nativa para Android 16 (API 36)

Proyecto Android nativo en **Kotlin + Jetpack Compose (Material 3)** configurado para **Android 16 (\`compileSdk = 36\`, \`targetSdk = 36\`, \`minSdk = 26\`)**, 100% compatible con el protocolo **ACE v3** (\`ace_integridad.py\`, \`ace_dispositivo.py\`, \`ace_nube_v3.py\` y \`ace_cloud_sync.py\`).

## Características implementadas
- **Identidad criptográfica Ed25519** almacenada con **Android Keystore + EncryptedSharedPreferences**.
- **Cadena inalterable local en SQLite (WAL)** con triggers \`BEFORE UPDATE\` / \`BEFORE DELETE\`.
- **Sincronización RPC segura con Supabase** (\`ace_listar_empleados\`, \`ace_v3_subir_eventos\`, \`ace_v3_listar_eventos\`) y autodescubrimiento desde \`ace_info.json\`.
- **Validación PBKDF2-HMAC-SHA256** idéntica al programa de escritorio Windows.
- **Edge-to-Edge nativo** obligatorio en Android 16.

## Cómo generar el archivo \`.apk\`

### Opción A — Sin instalar nada (GitHub Actions, 2 minutos)
1. Crea un repositorio privado en GitHub y sube el contenido de este ZIP.
2. Entra en la pestaña **Actions** y pulsa **Run workflow** en \`Compilar APK Android 16\`.
3. Al finalizar, descarga el artefacto \`ACE-ControlHorario-Android16-APK\` e instala el \`.apk\` en tu móvil Android 16.

### Opción B — En tu PC con Android Studio
1. Abre esta carpeta en **Android Studio** (Meerkat o superior con SDK 36 instalado).
2. Ve a **Build → Build Bundle(s) / APK(s) → Build APK(s)**.
3. El APK se generará en \`app/build/outputs/apk/debug/app-debug.apk\`.

## Enrolamiento en Supabase
Al abrir la app por primera vez, entra en la pestaña **Nube**, copia el **Código de enrolamiento** (\`equipo_id:clave_publica\`) y regístralo en Supabase en la tabla \`_ace_dispositivos\` con \`tipo = 'MOVIL'\`.
`;
}

export async function generarZipProyectoAndroid16(cfg: CloudConfig): Promise<Blob> {
  const zip = new JSZip();
  const root = zip.folder('ACE-ControlHorario-Android16')!;

  root.file('settings.gradle.kts', buildSettingsGradle());
  root.file('build.gradle.kts', buildRootGradle());
  root.file('gradle.properties', buildGradleProperties());
  root.file('README.md', buildReadmeMd());
  root.file('.github/workflows/build-apk.yml', buildGithubActionYml());

  const app = root.folder('app')!;
  app.file('build.gradle.kts', buildAppGradle());
  app.file('proguard-rules.pro', '# Reglas ProGuard para ACE Control Horario\n');

  const main = app.folder('src/main')!;
  main.file('AndroidManifest.xml', buildAndroidManifest());

  const pkg = main.folder('java/es/serviciostecnologicosai/acehorario')!;
  pkg.file('AceCrypto.kt', buildAceCryptoKt());
  pkg.file('AceDatabase.kt', buildAceDatabaseKt());
  pkg.file('AceCloudClient.kt', buildAceCloudClientKt(cfg.supabaseUrl));
  pkg.file('MainActivity.kt', buildMainActivityKt());

  return zip.generateAsync({type: 'blob'});
}

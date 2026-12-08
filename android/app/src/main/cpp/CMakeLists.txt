# On-device speech to text: whisper.cpp (static) + a small JNI library.
# arm64-v8a gets two builds of the same code: libzfwhisper.so (armv8-a, every 64-bit phone) and
# libzfwhisper_v82.so (armv8.2-a + dotprod + fp16, several times faster where supported). Kotlin picks one at runtime.
# The whisper.cpp source is fetched by CI into ./whisper.cpp (or downloaded here on the first configure).
cmake_minimum_required(VERSION 3.18)
project(zfwhisper C CXX)
include(ExternalProject)

set(ZF_WHISPER_VERSION "1.9.6")
set(WSRC "${CMAKE_CURRENT_SOURCE_DIR}/whisper.cpp")
if(NOT EXISTS "${WSRC}/include/whisper.h")
  file(LOCK "${CMAKE_CURRENT_SOURCE_DIR}" DIRECTORY GUARD PROCESS)
  if(NOT EXISTS "${WSRC}/include/whisper.h")
    set(TGZ "${CMAKE_CURRENT_BINARY_DIR}/whisper-${ZF_WHISPER_VERSION}.tar.gz")
    message(STATUS "downloading whisper.cpp v${ZF_WHISPER_VERSION}")
    file(DOWNLOAD "https://github.com/ggml-org/whisper.cpp/archive/refs/tags/v${ZF_WHISPER_VERSION}.tar.gz" "${TGZ}" STATUS ST TLS_VERIFY ON)
    list(GET ST 0 ST0)
    if(NOT ST0 EQUAL 0)
      message(FATAL_ERROR "whisper.cpp download failed: ${ST}")
    endif()
    file(ARCHIVE_EXTRACT INPUT "${TGZ}" DESTINATION "${CMAKE_CURRENT_BINARY_DIR}/wx")
    file(RENAME "${CMAKE_CURRENT_BINARY_DIR}/wx/whisper.cpp-${ZF_WHISPER_VERSION}" "${WSRC}")
  endif()
endif()

find_library(LOG_LIB log)
set(ZF_PREV "")

function(zf_variant NAME ARCH)
  set(BIN "${CMAKE_CURRENT_BINARY_DIR}/w-${NAME}")
  set(LIBS "${BIN}/lib/libwhisper.a" "${BIN}/lib/libggml.a" "${BIN}/lib/libggml-cpu.a" "${BIN}/lib/libggml-base.a")
  # the variants share one whisper.cpp source tree; configuring them at the same time races (CMakeLists configure_file
  # "No such file or directory" seen in CI), so each one waits for the one before it
  set(DEPS "")
  if(ZF_PREV)
    set(DEPS DEPENDS ${ZF_PREV})
  endif()
  ExternalProject_Add(wb_${NAME}
    ${DEPS}
    SOURCE_DIR "${WSRC}"
    BINARY_DIR "${BIN}"
    CMAKE_ARGS
      "-DCMAKE_TOOLCHAIN_FILE=${CMAKE_TOOLCHAIN_FILE}"
      "-DCMAKE_MAKE_PROGRAM=${CMAKE_MAKE_PROGRAM}"
      "-DANDROID_ABI=${ANDROID_ABI}"
      "-DANDROID_PLATFORM=${ANDROID_PLATFORM}"
      "-DANDROID_STL=c++_static"
      -DCMAKE_BUILD_TYPE=Release
      "-DCMAKE_ARCHIVE_OUTPUT_DIRECTORY=${BIN}/lib"
      -DCMAKE_POSITION_INDEPENDENT_CODE=ON
      -DBUILD_SHARED_LIBS=OFF
      -DGGML_NATIVE=OFF
      -DGGML_OPENMP=OFF
      -DGGML_CCACHE=OFF
      -DWHISPER_BUILD_EXAMPLES=OFF
      -DWHISPER_BUILD_TESTS=OFF
      -DWHISPER_BUILD_SERVER=OFF
      -DWHISPER_ALL_WARNINGS=OFF
      "-DGGML_CPU_ARM_ARCH=${ARCH}"
    BUILD_COMMAND "${CMAKE_COMMAND}" --build "${BIN}" --target whisper --config Release
    INSTALL_COMMAND ""
    BUILD_BYPRODUCTS ${LIBS}
  )
  add_library(${NAME} SHARED zfwhisper.cpp)
  add_dependencies(${NAME} wb_${NAME})
  target_include_directories(${NAME} PRIVATE "${WSRC}/include" "${WSRC}/ggml/include")
  target_compile_options(${NAME} PRIVATE -O2 -fvisibility=hidden)
  target_link_libraries(${NAME} -Wl,--start-group ${LIBS} -Wl,--end-group ${LOG_LIB} android dl m)
  target_link_options(${NAME} PRIVATE -Wl,--gc-sections -Wl,--exclude-libs,ALL -Wl,-z,max-page-size=16384)
  set(ZF_PREV wb_${NAME} PARENT_SCOPE)
endfunction()

if(ANDROID_ABI STREQUAL "arm64-v8a")
  zf_variant(zfwhisper "armv8-a")
  zf_variant(zfwhisper_v82 "armv8.2-a+dotprod+fp16")
else()
  zf_variant(zfwhisper "")
endif()

file(GLOB database_HDRS "${CMAKE_CURRENT_SOURCE_DIR}/*.h")

# Browser build only: the SQLite VFS that keeps world databases in OPFS.
set(database_emscripten_SRCS)
if(EMSCRIPTEN)
	set(database_emscripten_SRCS ${CMAKE_CURRENT_SOURCE_DIR}/sqlite_vfs_opfs.cpp)
else()
	list(FILTER database_HDRS EXCLUDE REGEX "/sqlite_vfs_opfs\\.h$")
endif()

set(database_SRCS
	${database_HDRS}
	${CMAKE_CURRENT_SOURCE_DIR}/database.cpp
	${CMAKE_CURRENT_SOURCE_DIR}/database-dummy.cpp
	${CMAKE_CURRENT_SOURCE_DIR}/database-files.cpp
	${CMAKE_CURRENT_SOURCE_DIR}/database-leveldb.cpp
	${CMAKE_CURRENT_SOURCE_DIR}/database-postgresql.cpp
	${CMAKE_CURRENT_SOURCE_DIR}/database-redis.cpp
	${CMAKE_CURRENT_SOURCE_DIR}/database-sqlite3.cpp
	${database_emscripten_SRCS}
	PARENT_SCOPE
)

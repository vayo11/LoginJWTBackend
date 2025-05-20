pipeline {
    agent any

    environment {
        AWS_REGION = 'us-east-1'
        S3_BUCKET = 'autismoamigo-backend-deploy'
        APP_NAME = 'loginjwtbackend'
        PACKAGE_NAME = "LoginJWTBackend-${BUILD_NUMBER}.tar.gz"
    }

    stages {
        stage('Limpiar Workspace') {
            steps {
                deleteDir()
            }
        }

        stage('Verificar Node.js') {
            steps {
                script {
                    sh 'command -v node'
                    sh 'node -v'
                    sh 'npm -v'
                    echo "✔️ Node.js y npm están instalados"
                }
            }
        }

        stage('Clonar Repositorio') {
            steps {
                checkout([$class: 'GitSCM',
                    branches: [[name: '*/main']],
                    userRemoteConfigs: [[
                        url: 'https://github.com/vayo11/LoginJWTBackend.git',
                        credentialsId: 'github-token-id'
                    ]]
                ])
            }
        }

        stage('Instalar Dependencias') {
            steps {
                sh 'npm install'
            }
        }

        stage('Empaquetar Código en tar.gz') {
            steps {
                script {
                    sh """
                        tar --exclude=*.tar.gz --exclude=.git -czf ${PACKAGE_NAME} . || true
                        ls -lh ${PACKAGE_NAME}
                    """
                }
            }
        }

        stage('Subir a S3') {
            steps {
                script {
                    def exists = fileExists("${PACKAGE_NAME}")
                    if (!exists) {
                        error "❌ Archivo ${PACKAGE_NAME} no fue generado correctamente"
                    }

                    sh """
                        aws s3 cp ${PACKAGE_NAME} s3://${S3_BUCKET}/${APP_NAME}/${PACKAGE_NAME} --region ${AWS_REGION}
                    """
                }
            }
        }

        stage('Crear entorno si no existe') {
            steps {
                echo "🔧 Aquí iría la lógica para crear entorno en Elastic Beanstalk, si aplica"
            }
        }

        stage('Crear versión y desplegar') {
            steps {
                echo "🚀 Aquí iría la lógica para crear versión en EB y desplegar usando AWS CLI"
            }
        }
    }

    post {
        success {
            echo '✅ Pipeline finalizado correctamente'
        }
        failure {
            echo '❌ Pipeline falló - revisar los logs'
        }
        always {
            cleanWs()
        }
    }
}
